import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { hydrateOfflineDraft, offlineReplayBase } from "@shared/realtime/draftRecovery";
import { moveItems } from "@shared/editor/listEdits";
import { EDITOR_RULES } from "@shared/editor/editorRules";
import { peerWrite } from "@shared/realtime/__tests__/peerWrite";
import { getMarkdownYText } from "@shared/realtime/markdownFields";
import {
  APPLY_COALESCE_MS,
  createTextBinding,
  PUSH_DEBOUNCE_MS,
  TYPING_IDLE_MS,
  WORDS_WAIT_MS,
  type TextBinding,
} from "@shared/realtime/textBinding";
import type { MobileRecoveredDraft } from "@shared/realtime/draftStorage";
import { createShownField, type FieldRules, type ShownField } from "@shared/mentions/shownField";
import {
  aroundPieces,
  insertMention,
  showSource,
  sourceOf,
  toShownIndex,
  toSourceIndex,
  typeInto,
} from "@shared/mentions/shownText";
import { tickIn } from "@shared/markdown/boxes";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { SAMPLE, seeded } from "@shared/mentions/__tests__/sourceSamples";

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const note = (label: string, id: number) => `[[[${label}|urn:uniffy:content:NOTE:ID-${id}]]]`;

/** The editor of a phone without its screen: an input, its field and the live document. */
class Phone {
  readonly doc = new Y.Doc();
  readonly field: ShownField;
  readonly sent: Uint8Array[] = [];
  binding!: TextBinding;
  /** What the input holds. It shows a merge only once `render` ran. */
  input: string;
  caret = 0;
  private remote = false;

  constructor(
    private readonly loaded: string,
    private readonly draft: MobileRecoveredDraft | null = null,
    rules: FieldRules = {},
  ) {
    this.field = createShownField(loaded, rules);
    this.input = this.field.current().text;
    this.doc.on("update", (update: Uint8Array) => {
      if (!this.remote) this.sent.push(update);
    });
  }

  private readonly callbacks = {
    getLocalCanonical: () => sourceOf(this.field.current()),
    getLoadedCanonical: (): string | null => this.loaded,
    applyRemote: (source: string, mapIndex: (index: number) => number) => {
      const current = this.field.current();
      const next = showSource(source);
      const caret = this.caret;
      this.caret = toShownIndex(next, mapIndex(toSourceIndex(current, caret)));
      this.field.merge(next, { start: caret, end: caret });
    },
  };

  /** The first answer of the server arrives. */
  async sync(state: Uint8Array): Promise<void> {
    if (this.draft) hydrateOfflineDraft([this.draft], this.callbacks);
    this.receive(state);
    this.binding = createTextBinding({
      ydoc: this.doc,
      origin: this,
      whenSynced: Promise.resolve(),
      callbacks: {
        ...this.callbacks,
        getLoadedCanonical: () =>
          this.draft ? offlineReplayBase(this.draft, this.source()) : this.loaded,
      },
      onLive: () => {},
    });
    await Promise.resolve();
  }

  receive(update: Uint8Array): void {
    this.remote = true;
    Y.applyUpdate(this.doc, update);
    this.remote = false;
  }

  source(): string {
    return getMarkdownYText(this.doc).toString();
  }

  render(): void {
    this.input = this.field.current().text;
  }

  /** Replaces a range of what the input holds, as a key or a selection does. */
  type(start: number, end: number, insert: string): void {
    // An input reports nothing when its text stays as it was.
    if (this.input.slice(start, end) === insert) return;
    this.input = this.input.slice(0, start) + insert + this.input.slice(end);
    const behind = start + insert.length;
    this.field.type(this.input, { start, end }, behind);
    this.caret = this.field.cursor()?.start ?? behind;
    this.push();
  }

  push(from = this.field.origin()): void {
    this.binding.schedule(sourceOf(this.field.current()), sourceOf(from));
    vi.advanceTimersByTime(PUSH_DEBOUNCE_MS);
  }

  typeAfter(word: string, insert: string): void {
    const at = this.input.indexOf(word) + word.length;
    this.type(at, at, insert);
  }

  settle(): void {
    this.binding.flush();
    vi.advanceTimersByTime(APPLY_COALESCE_MS + TYPING_IDLE_MS * 2);
    this.render();
  }
}

function stateOf(source: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  getMarkdownYText(doc).insert(0, source);
  return Y.encodeStateAsUpdate(doc);
}

async function phoneWith(source: string, rules?: FieldRules): Promise<Phone> {
  const phone = new Phone(source, null, rules);
  await phone.sync(stateOf(source));
  return phone;
}

/** Two phones that hear each other only through `exchange`. */
async function pair(source: string, rules?: FieldRules) {
  const [one, two] = [await phoneWith(source, rules), await phoneWith(source, rules)];
  const exchange = () => {
    one.binding.flush();
    two.binding.flush();
    const [fromOne, fromTwo] = [one.sent.splice(0), two.sent.splice(0)];
    for (const update of fromOne) two.receive(update);
    for (const update of fromTwo) one.receive(update);
  };
  const settle = () => {
    exchange();
    one.settle();
    two.settle();
    expect(two.source()).toBe(one.source());
    for (const phone of [one, two]) {
      expect(sourceOf(phone.field.current())).toBe(phone.source());
    }
    return one.source();
  };
  return { one, two, exchange, settle };
}

describe("an editor that only opens", () => {
  it("sends nothing when it opens, syncs and attaches again", async () => {
    const phone = await phoneWith(SAMPLE);
    phone.settle();
    phone.binding.applyNow();
    const again = await phoneWith(SAMPLE);
    again.binding.dispose();
    phone.binding.dispose();
    expect([...phone.sent, ...again.sent]).toEqual([]);
    expect(phone.source()).toBe(SAMPLE);
  });

  it("sends nothing when others changed the text since it was loaded", async () => {
    const phone = new Phone(SAMPLE);
    const newer = `${note("New", 9)}\n${SAMPLE.replace("first clip", "other clip")}`;
    await phone.sync(stateOf(newer));
    phone.settle();
    phone.binding.dispose();
    expect(phone.sent).toEqual([]);
    expect(sourceOf(phone.field.current())).toBe(newer);
  });

  it("sends nothing for a draft that the server has already", async () => {
    const draft = {
      id: "d",
      generation: "unmerged:x",
      text: `${SAMPLE}x`,
      base: SAMPLE,
      update: "",
    };
    const phone = new Phone(SAMPLE, draft);
    await phone.sync(stateOf(`${SAMPLE}x`));
    phone.settle();
    expect(phone.sent).toEqual([]);
    expect(phone.source()).toBe(`${SAMPLE}x`);
  });
});

it("sends an offline draft as the letters that were typed and nothing else", async () => {
  const typed = typeInto(showSource(SAMPLE), `${showSource(SAMPLE).text}offline`, {
    start: 0,
    end: 0,
  });
  const text = sourceOf(typed);
  const draft = { id: "d", generation: "unmerged:x", text, base: SAMPLE, update: "" };
  const phone = new Phone(SAMPLE, draft);
  await phone.sync(stateOf(SAMPLE));
  expect(phone.source()).toBe(`${SAMPLE}offline`);
  expect(phone.sent).toHaveLength(1);
  expect(phone.sent[0].length).toBeLessThan(80);
});

describe("typing beside a mention that another person changes", () => {
  const BEFORE = `see ${note("Notes", 1)} now ${note("Notes", 2)} end`;

  it.each([
    [
      "renames",
      `see ${note("Plans", 1)} now ${note("Notes", 2)} end`,
      `see ${note("Plans", 1)}! now ${note("Notes", 2)} end`,
    ],
    [
      "points elsewhere",
      `see ${note("Notes", 3)} now ${note("Notes", 2)} end`,
      `see ${note("Notes", 3)}! now ${note("Notes", 2)} end`,
    ],
    ["deletes", `see  now ${note("Notes", 2)} end`, `see ! now ${note("Notes", 2)} end`],
    [
      "moves",
      `see  now ${note("Notes", 2)} end ${note("Notes", 1)}`,
      `see ! now ${note("Notes", 2)} end ${note("Notes", 1)}`,
    ],
  ])("keeps the letter when the other one %s it", async (_, changed, expected) => {
    // Before the other change arrives, before it is shown, and after that.
    for (const order of ["first", "unseen", "late", "shown"]) {
      const phone = await phoneWith(BEFORE);
      if (order === "first") phone.typeAfter("see @Notes", "!");
      if (order === "first") phone.binding.flush();
      const merged = order === "first" ? changed.replace(" now", "! now") : changed;
      peerWrite(phone.doc, merged, "web");
      if (order === "late") phone.binding.applyNow();
      if (order === "shown") {
        phone.settle();
        const at = phone.input.indexOf(" now");
        phone.type(at, at, "!");
      } else if (order !== "first") phone.typeAfter("see @Notes", "!");
      phone.settle();
      expect(phone.source(), order).toBe(expected);
      expect(sourceOf(phone.field.current()), order).toBe(expected);
    }
  });

  it("keeps the cursor behind a mention that gets a new name", async () => {
    const phone = await phoneWith(BEFORE);
    phone.caret = "see @Notes".length;
    peerWrite(phone.doc, BEFORE.replace("Notes", "Long plans"), "web");
    phone.settle();
    expect(phone.caret).toBe("see @Long plans".length);
  });

  it("leaves no rest of a mention that one deletes while the other one renames it", async () => {
    const phone = await phoneWith(BEFORE);
    peerWrite(phone.doc, BEFORE.replace("Notes", "Plans"), "web");
    const at = phone.input.indexOf("@Notes");
    phone.type(at, at + "@Notes".length, "");
    phone.settle();
    expect(phone.source()).toBe(BEFORE.replace("Notes", "Plans"));
  });
});

describe("two phones", () => {
  it("takes out one of two equal names while the other phone writes at the second", async () => {
    const { one, two, settle } = await pair(`${note("Notes", 1)} ${note("Notes", 2)}`);
    one.type(0, "@Notes ".length, "");
    two.type(two.input.length, two.input.length, " ok");
    expect(settle()).toBe(`${note("Notes", 2)} ok`);
  });

  it("takes out both when each phone deletes another one", async () => {
    const { one, two, settle } = await pair(`${note("Notes", 1)} ${note("Notes", 2)}`);
    one.type(0, "@Notes ".length, "");
    two.type("@Notes".length, two.input.length, "");
    expect(settle()).toBe("");
  });

  it("keeps what one writes in a paragraph while the other joins it with the one above", async () => {
    const { one, two, settle } = await pair(`one\n\n${note("Notes", 1)} two\n\nthree`);
    one.type("one".length, "one\n\n".length, "");
    two.typeAfter("two", " more");
    expect(settle()).toBe(`one${note("Notes", 1)} two more\n\nthree`);
  });

  it("takes out what the other one just wrote, and it does not come back", async () => {
    const { one, two, settle } = await pair("start");
    two.typeAfter("start", " many words of two");
    settle();
    one.type("start ".length, one.input.length, "x");
    expect(settle()).toBe("start x");
  });

  it("loses no mention and cuts none through random edits at once", async () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const rand = seeded(seed * 7919);
      const known = new Map<string, number>();
      let id = 0;
      const mention = () => {
        id += 1;
        known.set(note(["Notes", "Plans"][rand(2)], id), 0);
        return [...known.keys()][known.size - 1];
      };
      const words = ["a ", "word ", "\n", "@Notes ", "s", ". "];
      const start = Array.from({ length: 12 }, () =>
        rand(2) ? mention() + (rand(3) ? " " : "") : words[rand(words.length)],
      ).join("");
      const { one, two, exchange, settle } = await pair(start);

      for (let step = 0; step < 40; step += 1) {
        const phone = rand(2) ? one : two;
        const roll = rand(10);
        if (roll < 5) {
          const before = phone.field.current();
          const isShown = before.text === phone.input;
          let from = rand(phone.input.length + 1);
          let to = Math.min(phone.input.length, from + (rand(3) ? 0 : rand(14)));
          if (isShown && rand(4))
            ({ start: from, end: to } = aroundPieces(before, { start: from, end: to }));
          phone.type(from, to, ["", "s", "@", "x ", "\n", "No"][rand(6)]);
          if (isShown) {
            const left = phone.field.current().pieces.map((piece) => piece.raw);
            for (const { raw } of before.pieces) if (!left.includes(raw)) known.set(raw, 1);
          } else {
            // The input still held an older text, so look at what that one lost.
            for (const raw of known.keys()) known.set(raw, known.get(raw) || 2);
          }
        } else if (roll < 6) {
          phone.render();
          const raw = mention();
          const [, label, urn] = /\[\[\[(.*?)\|(.*?)\]\]\]/.exec(raw)!;
          const at = rand(phone.input.length + 1);
          const current = phone.field.current();
          const place = aroundPieces(current, { start: at, end: at });
          phone.field.edit(insertMention(current, place, { label, urn }).shown, place);
          phone.render();
          phone.push(current);
        } else if (roll < 8) exchange();
        else {
          vi.advanceTimersByTime(rand(2500));
          if (rand(2)) phone.render();
        }
      }

      const end = settle();
      let rest = end;
      for (const [raw, state] of known) {
        const times = end.split(raw).length - 1;
        if (state === 0) expect(times, `seed ${seed}: ${raw}`).toBe(1);
        else expect(times, `seed ${seed}: ${raw}`).toBeLessThanOrEqual(1);
        rest = rest.replaceAll(raw, "");
      }
      expect(rest, `seed ${seed}`).not.toMatch(/\[\[|\]\]|urn:|\|/);
    }
  });
});

it("sends a new line with its first word, or after a while without one", async () => {
  const phone = await phoneWith("- a\n\nb", EDITOR_RULES);
  phone.typeAfter("a", "\n");
  phone.render();
  expect(phone.sent).toHaveLength(0);
  phone.type(phone.caret, phone.caret, "x");
  phone.render();
  expect(phone.sent).toHaveLength(1);
  expect(phone.source()).toBe("- a\n- x\n\nb");
  phone.typeAfter("x", "\n");
  phone.render();
  expect(phone.sent).toHaveLength(1);
  vi.advanceTimersByTime(WORDS_WAIT_MS);
  expect(phone.source()).toBe("- a\n- x\n- \n\nb");
});

it("sends a word at once and the space behind it with the next one", async () => {
  const phone = await phoneWith("a\n\nb", EDITOR_RULES);
  phone.type(1, 1, " word ");
  expect(phone.source()).toBe("a word\n\nb");
  phone.type(phone.caret, phone.caret, " ");
  expect(phone.sent).toHaveLength(1);
  phone.type(phone.caret, phone.caret, "x");
  expect(phone.source()).toBe("a word  x\n\nb");
  phone.type(phone.caret, phone.caret, " ");
  const at = phone.input.indexOf("b") + 1;
  phone.type(at, at, "!");
  expect(phone.source()).toBe("a word  x \n\nb!");
});

it("keeps words whole beside a web editor that writes and drops spaces at the end of a line", async () => {
  const words = "the quick brown fox";
  const phone = await phoneWith("web\n\nphone", EDITOR_RULES);
  const web = new Y.Doc();
  Y.applyUpdate(web, stateOf("web\n\nphone"));
  const toPhone: Uint8Array[] = [];
  web.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "web") toPhone.push(update);
  });
  const webText = () => getMarkdownYText(web).toString();
  phone.typeAfter("phone", " ");
  for (const letter of words) {
    phone.type(phone.caret, phone.caret, letter);
    phone.render();
    // What both wrote meets only after both wrote.
    peerWrite(
      web,
      webText()
        .replace(/^web1*/, "$&1")
        .replace(/ +$/gm, ""),
      "web",
    );
    for (const update of phone.sent.splice(0)) Y.applyUpdate(web, update, "phone");
    for (const update of toPhone.splice(0)) phone.receive(update);
  }
  phone.settle();
  expect(phone.source()).toBe(`web${"1".repeat(words.length)}\n\nphone ${words}`);
});

it("keeps a mark that is typed by hand until its first word", async () => {
  const phone = await phoneWith("a\n\nb", EDITOR_RULES);
  phone.typeAfter("a", "\n");
  phone.render();
  for (const key of "1. ") phone.type(phone.caret, phone.caret, key);
  const before = phone.sent.length;
  expect(phone.source()).not.toContain("1.");
  phone.type(phone.caret, phone.caret, "x");
  expect(phone.sent.length).toBe(before + 1);
  expect(phone.source()).toBe("a\n\n1. x\n\nb");
  phone.type(phone.caret - 1, phone.caret, "");
  expect(phone.source()).toBe("a\n\n1. x\n\nb");
  phone.type(phone.caret, phone.caret, "y");
  expect(phone.source()).toBe("a\n\n1. y\n\nb");
});

it("sends a new line at once when the next key is somewhere else", async () => {
  const phone = await phoneWith("one two\n\nb", EDITOR_RULES);
  phone.typeAfter("one", "\n");
  phone.render();
  expect(phone.sent).toHaveLength(0);
  const at = phone.input.indexOf("b") + 1;
  phone.type(at, at, "!");
  expect(phone.sent).toHaveLength(2);
  expect(phone.source()).toBe("one\n\ntwo\n\nb!");
});

it("keeps every mention beside a web editor that rewrites the text", async () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const rand = seeded(seed * 104729);
    const raws = Array.from({ length: 6 }, (_, i) => note(["Notes", "Plans"][i % 2], i + 1));
    const phone = await phoneWith(raws.join(" and "));
    let typed = 0;
    for (let step = 0; step < 30; step += 1) {
      const roll = rand(4);
      if (roll < 2) {
        const { start } = aroundPieces(phone.field.current(), { start: rand(60), end: 0 });
        const at = Math.min(start, phone.input.length);
        if (phone.input === phone.field.current().text) {
          phone.type(at, at, "x");
          typed += 1;
        }
      } else if (roll < 3) {
        // The web writes its own text over the whole line, in the smallest change of letters.
        const parts = phone.source().split(" and ");
        const which = rand(parts.length);
        if (rand(2))
          parts[which] = parts[which].replace(/Notes|Plans/, rand(2) ? "Notes" : "Plans");
        else parts.push(...parts.splice(which, 1));
        peerWrite(phone.doc, parts.join(" and "), "web");
      } else {
        vi.advanceTimersByTime(rand(2500));
        if (rand(2)) phone.render();
      }
    }
    phone.settle();
    const end = phone.source();
    expect(sourceOf(phone.field.current())).toBe(end);
    const ids = showSource(end).pieces.map((piece) => /ID-\d/.exec(piece.raw)?.[0]);
    expect(ids.toSorted(), `seed ${seed}`).toEqual(raws.map((_, i) => `ID-${i + 1}`));
    const letters = showSource(end).text.replace(/@Notes|@Plans| and /g, "");
    expect(letters, `seed ${seed}`).toBe("x".repeat(typed));
  }
});

describe("two people in one list", () => {
  /** A tap on a box of the reading page, which draws the text the phone holds. */
  const tap = (phone: Phone, index: number, checked = false) =>
    phone.binding.change((text) => {
      const drawn = { source: sourceOf(phone.field.current()), index, checked };
      const found = tickIn(drawn, text);
      return found && { index: found.index, deleteCount: 1, insert: found.insert };
    });
  const enter = (phone: Phone, word: string, text: string) => {
    phone.render();
    phone.typeAfter(word, "\n");
    phone.render();
    for (const letter of text) {
      phone.type(phone.caret, phone.caret, letter);
      phone.render();
    }
  };

  it("keeps both of two ticks at once, each as one letter", async () => {
    const { one, two, settle } = await pair("- [ ] a\n- [ ] b\n- [x] c", EDITOR_RULES);
    const lengths = [one, two].map((phone) => phone.source().length);
    expect(tap(one, 0)).toBe(true);
    expect(tap(two, 1)).toBe(true);
    expect([one, two].map((phone) => phone.source().length)).toEqual(lengths);
    for (const phone of [one, two]) {
      expect(phone.sent).toHaveLength(1);
      expect(phone.sent[0].length).toBeLessThan(80);
    }
    expect(settle()).toBe("- [x] a\n- [x] b\n- [x] c");
  });

  it("leaves one tick when both tick the same box", async () => {
    const { one, two, exchange, settle } = await pair("- [ ] a\n- [ ] b", EDITOR_RULES);
    tap(one, 0);
    exchange();
    // The second finger came down before the page showed the first tick.
    expect(tap(two, 0)).toBe(false);
    expect(settle()).toBe("- [x] a\n- [ ] b");
  });

  it("ticks the right box while the other one adds and deletes items", async () => {
    const { one, two, exchange, settle } = await pair("- [ ] a\n- [ ] b\n- [ ] c", EDITOR_RULES);
    enter(two, "- [ ] a", "new");
    exchange();
    expect(tap(one, 1)).toBe(true);
    expect(settle()).toBe("- [ ] a\n- [ ] new\n- [x] b\n- [ ] c");
    const at = two.input.indexOf("- [ ] new\n");
    two.type(at, at + "- [ ] new\n".length, "");
    exchange();
    expect(tap(one, 1)).toBe(false);
    expect(settle()).toBe("- [ ] a\n- [x] b\n- [ ] c");
  });

  it("keeps the item of each when both press Enter in the same list", async () => {
    const { one, two, settle } = await pair("- a\n- b\n- c", EDITOR_RULES);
    enter(one, "- a", "one");
    enter(two, "- c", "two");
    expect(settle()).toBe("- a\n- one\n- b\n- c\n- two");
  });

  it("keeps the item of each when both press Enter at the same place", async () => {
    const { one, two, settle } = await pair("- a", EDITOR_RULES);
    enter(one, "- a", "one");
    enter(two, "- a", "two");
    expect(["- a\n- one\n- two", "- a\n- two\n- one"]).toContain(settle());
  });

  it.each([
    ["- a", "- a\n- new"],
    ["1. a", "1. a\n2. new"],
    ["- [ ] a", "- [ ] a\n- [ ] new"],
  ])("keeps a new item whole while a web editor trims the empty one below %j", async (a, after) => {
    for (const isShown of [false, true]) {
      const phone = await phoneWith(a, EDITOR_RULES);
      phone.typeAfter("a", "\n");
      phone.render();
      vi.advanceTimersByTime(WORDS_WAIT_MS);
      peerWrite(phone.doc, phone.source().trimEnd(), "web");
      if (isShown) phone.settle();
      expect(phone.input.endsWith(" ")).toBe(!isShown);
      for (const letter of "new") {
        phone.type(phone.caret, phone.caret, letter);
        phone.render();
      }
      phone.settle();
      expect(phone.source()).toBe(after);
      expect(phone.input).toBe(after);
    }
  });

  it("counts on for a reader when both add to a numbered list", async () => {
    const { one, two, settle } = await pair("1. a\n2. b\n3. c", EDITOR_RULES);
    enter(one, "1. a", "one");
    enter(two, "2. b", "two");
    const [list] = parseMarkdown(settle(), "space");
    expect(list).toMatchObject({ type: "list", start: 1, items: { length: 5 } });
    // The next step in the list puts the numbers of the source right as well.
    enter(one, "1. a", "x");
    expect(settle()).toBe("1. a\n2. x\n3. one\n4. b\n5. two\n6. c");
  });

  it("leaves the words below alone when the numbers move on", async () => {
    const { one, two, settle } = await pair("1. a\n2. bread\n3. cheese", EDITOR_RULES);
    enter(one, "1. a", "x");
    two.typeAfter("bread", " and butter");
    const at = two.input.indexOf("cheese");
    two.type(at, at + "cheese".length, "ham");
    expect(settle()).toBe("1. a\n2. x\n3. bread and butter\n4. ham");
  });

  it("moves an item in while the other one writes into it", async () => {
    const { one, two, settle } = await pair("- a\n- b\n- c", EDITOR_RULES);
    const caret = { start: one.input.indexOf("b") + 1, end: one.input.indexOf("b") + 1 };
    const moved = moveItems(one.field.current(), caret, 1);
    if (!moved) throw new Error("not moved");
    const before = one.field.current();
    one.field.edit(moved.shown, caret);
    one.render();
    one.push(before);
    two.typeAfter("- b", "ee");
    expect(settle()).toBe("- a\n  - bee\n- c");
  });

  it("writes beside a table while the other one changes a cell", async () => {
    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    const { one, two, settle } = await pair(`x\n\n${table}\n\ny`, EDITOR_RULES);
    one.typeAfter("x", " more");
    peerWrite(two.doc, `x\n\n${table.replace("1", "one")}\n\ny`, "sheet");
    two.sent.push(Y.encodeStateAsUpdate(two.doc));
    one.typeAfter("y", "es");
    expect(settle()).toBe(`x more\n\n${table.replace("1", "one")}\n\nyes`);
  });
});
