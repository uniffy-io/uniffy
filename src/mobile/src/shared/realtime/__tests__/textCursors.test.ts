import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { peerWrite } from "@shared/realtime/__tests__/peerWrite";
import { RICH_TEXT_FIELD } from "@shared/realtime/fragmentLetters";
import { getMarkdownYText } from "@shared/realtime/markdownFields";
import { createCursorSender, watchCursors, type TextCursors } from "@shared/realtime/textCursors";

type Rich = Y.XmlElement | Y.XmlText;

const words = (...parts: (string | [string, object])[]) => {
  const text = new Y.XmlText();
  let at = 0;
  for (const part of parts) {
    const [insert, look] = typeof part === "string" ? [part, {}] : part;
    text.insert(at, insert, look);
    at += insert.length;
  }
  return text;
};

const element = (name: string, ...children: Rich[]) => {
  const made = new Y.XmlElement(name);
  made.insert(0, children);
  return made;
};

const SOURCE =
  "# Plan\n\nAsk [[[Maria|urn:uniffy:user:1]]] about **the offer** today\n\n- one\n- two\n\n![x](/p.png)\n\nlast";

/** The rich text that the web editor makes of it. */
const richText = () => [
  element("heading", words("Plan")),
  element(
    "paragraph",
    words("Ask "),
    element("mention"),
    words(" about ", ["the offer", { strong: {} }], " today"),
  ),
  element(
    "bullet_list",
    element("list_item", element("paragraph", words("one"))),
    element("list_item", element("paragraph", words("two"))),
  ),
  element("image-block"),
  element("paragraph", words("last")),
];

function pair(source: string, rich: () => Rich[] = () => []) {
  const docs = [new Y.Doc(), new Y.Doc()].map((ydoc) => ({ ydoc, awareness: new Awareness(ydoc) }));
  const [web, phone] = docs;
  for (const [from, to] of [
    [web, phone],
    [phone, web],
  ]) {
    from.ydoc.on("update", (update, origin) => {
      if (origin !== "wire") Y.applyUpdate(to.ydoc, update, "wire");
    });
    from.awareness.on("update", (_: unknown, origin: unknown) => {
      if (origin === "wire") return;
      const update = encodeAwarenessUpdate(from.awareness, [from.awareness.clientID]);
      applyAwarenessUpdate(to.awareness, update, "wire");
    });
  }
  web.ydoc.transact(() => {
    getMarkdownYText(web.ydoc).insert(0, source);
    web.ydoc.getXmlFragment(RICH_TEXT_FIELD).insert(0, rich());
  });
  web.awareness.setLocalStateField("user", { id: "maria", name: "Maria" });
  phone.awareness.setLocalStateField("user", { id: "ben", name: "Ben" });
  return { web, phone };
}

/** The block of the rich text at a path of children. */
function at(ydoc: Y.Doc, ...path: number[]): Rich {
  let found: Y.XmlFragment | Rich = ydoc.getXmlFragment(RICH_TEXT_FIELD);
  for (const index of path) found = (found as Y.XmlElement).get(index) as Rich;
  return found as Rich;
}

const place = (type: Rich, index: number) => Y.createRelativePositionFromTypeIndex(type, index);

const withSigns = ({ source, cursors }: TextCursors) =>
  cursors.map(({ anchor, head }) => {
    const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
    const inner = from === to ? "^" : `<${source.slice(from, to)}>`;
    return source.slice(Math.max(0, from - 4), from) + inner + source.slice(to, to + 4);
  });

let stops: (() => void)[] = [];
const watch = (doc: ReturnType<typeof pair>["web"], readerId?: string) => {
  let now: TextCursors = { source: "", cursors: [] };
  const seen = vi.fn((cursors: TextCursors) => {
    now = cursors;
  });
  stops.push(watchCursors(doc, readerId, seen));
  return { now: () => now, seen };
};
const sender = (doc: ReturnType<typeof pair>["web"]) => {
  const made = createCursorSender(doc);
  stops.push(made.dispose);
  return made;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  vi.useRealTimers();
});

describe("cursor of the web editor on a phone", () => {
  const tell = (doc: ReturnType<typeof pair>["web"], anchor: unknown, head = anchor) => {
    doc.awareness.setLocalStateField("cursor", { anchor, head });
    vi.advanceTimersByTime(200);
  };

  it("finds the letter behind a mention and inside of bold words", () => {
    const { web, phone } = pair(SOURCE, richText);
    const { now } = watch(phone);
    const text = at(web.ydoc, 1, 2);
    tell(web, place(text, 7));
    expect(withSigns(now())).toEqual(["out ^**th"]);
    tell(web, place(text, 7), place(text, 10));
    expect(withSigns(now())).toEqual(["out <**the> off"]);
    expect(now().cursors[0]).toMatchObject({ key: "maria", name: "Maria" });
  });

  it("finds items, a chosen picture and the end of the note", () => {
    const { web, phone } = pair(SOURCE, richText);
    const { now } = watch(phone);
    tell(web, place(at(web.ydoc, 2, 1, 0, 0), 2));
    expect(withSigns(now())).toEqual(["- tw^o\n\n!"]);
    const fragment = web.ydoc.getXmlFragment(RICH_TEXT_FIELD) as unknown as Rich;
    tell(web, place(fragment, 3), place(fragment, 4));
    expect(withSigns(now())).toEqual(["wo\n\n<![x](/p.png)\n\n>last"]);
    tell(web, place(fragment, 5));
    expect(withSigns(now())).toEqual(["last^"]);
  });

  it("moves with edits before the writer moves, and counts typing as a move", () => {
    const { web, phone } = pair(SOURCE, richText);
    const { now } = watch(phone);
    tell(web, place(at(web.ydoc, 2, 1, 0, 0), 2));
    const before = now().cursors[0].movedAt;
    vi.advanceTimersByTime(5000);
    peerWrite(phone.ydoc, SOURCE.replace("# Plan", "# Plan for today"), "phone");
    vi.advanceTimersByTime(200);
    expect(withSigns(now())).toEqual(["- tw^o\n\n!"]);
    expect(now().cursors[0].movedAt).toBe(before);

    web.ydoc.transact(() => {
      (at(web.ydoc, 2, 1, 0, 0) as Y.XmlText).insert(2, "XY");
      const ytext = getMarkdownYText(web.ydoc);
      ytext.insert(ytext.toString().indexOf("- two") + 4, "XY");
    });
    vi.advanceTimersByTime(200);
    expect(withSigns(now())).toEqual(["twXY^o\n\n!"]);
    expect(now().cursors[0].movedAt).toBeGreaterThan(before);
  });

  it("rests at the last sure letter where both texts differ", () => {
    const { web, phone } = pair(SOURCE, richText);
    const { now } = watch(phone);
    (at(web.ydoc, 4, 0) as Y.XmlText).insert(4, " words not there yet");
    tell(web, place(at(web.ydoc, 4, 0), 14));
    expect(withSigns(now())).toEqual(["last^"]);
    web.ydoc
      .getXmlFragment(RICH_TEXT_FIELD)
      .insert(5, [element("paragraph"), element("paragraph")]);
    tell(web, place(at(web.ydoc, 6), 0));
    expect(withSigns(now())).toEqual(["last^"]);
  });

  it("shows nothing for a place that is gone or broken", () => {
    const { web, phone } = pair(SOURCE, richText);
    const { now } = watch(phone);
    tell(web, { type: "nonsense" });
    expect(now().cursors).toEqual([]);
    tell(web, place(at(web.ydoc, 4, 0), 2));
    expect(now().cursors).toHaveLength(1);
    tell(web, null);
    expect(now().cursors).toEqual([]);
  });

  it("leaves out the reader and one that left", () => {
    const { web, phone } = pair(SOURCE, richText);
    const own = watch(phone, "maria");
    const { now } = watch(phone, "ben");
    tell(web, place(at(web.ydoc, 4, 0), 2));
    expect(own.seen).not.toHaveBeenCalled();
    expect(now().cursors).toHaveLength(1);
    web.awareness.setLocalState(null);
    vi.advanceTimersByTime(200);
    expect(now().cursors).toEqual([]);
  });
});

describe("cursor of a phone", () => {
  const stored = (doc: ReturnType<typeof pair>["web"]) =>
    doc.awareness.getLocalState() as { cursor?: { head: unknown }; textCursor?: unknown };
  const onWeb = ({ web, phone }: ReturnType<typeof pair>) => {
    const told = stored(phone).cursor;
    if (!told) return null;
    const json = JSON.parse(JSON.stringify(told.head));
    return Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON(json),
      web.ydoc,
    );
  };
  const caretAt = (source: string, marked: string) => () => {
    const index = source.indexOf(marked.replace("^", "")) + marked.indexOf("^");
    return { source, caret: { anchor: index, head: index } };
  };

  it("tells the web the place in its own text", () => {
    const docs = pair(SOURCE, richText);
    const { move } = sender(docs.phone);
    move(caretAt(SOURCE, "the of^fer"));
    vi.advanceTimersByTime(200);
    expect(onWeb(docs)).toMatchObject({ type: at(docs.web.ydoc, 1, 2), index: 13 });
    move(caretAt(SOURCE, "^- two"));
    vi.advanceTimersByTime(200);
    expect(onWeb(docs)).toMatchObject({ type: at(docs.web.ydoc, 2, 1, 0, 0), index: 0 });
  });

  it("tells another phone the same letter, also in a note without rich text", () => {
    const docs = pair(SOURCE);
    const { now } = watch(docs.web);
    sender(docs.phone).move(caretAt(SOURCE, "the of^fer"));
    vi.advanceTimersByTime(300);
    expect(stored(docs.phone).cursor).toBeNull();
    expect(withSigns(now())).toEqual(["e of^fer*"]);
  });

  it("follows when the web takes over what the phone typed", () => {
    const docs = pair(SOURCE, richText);
    const next = `${SOURCE} words`;
    const { move } = sender(docs.phone);
    move(caretAt(next, "words^"));
    vi.advanceTimersByTime(200);
    expect(onWeb(docs)).toMatchObject({ index: 4 });
    peerWrite(docs.phone.ydoc, next, "phone");
    (at(docs.web.ydoc, 4, 0) as Y.XmlText).insert(4, " words");
    vi.advanceTimersByTime(200);
    expect(onWeb(docs)).toMatchObject({ index: 10 });
  });

  it("sends a place once, and nothing of it goes into the document", () => {
    const docs = pair(SOURCE, richText);
    const sent = vi.fn();
    const written = vi.fn();
    docs.phone.awareness.on("change", sent);
    docs.phone.ydoc.on("update", written);
    const { move, leave } = sender(docs.phone);
    for (let i = 0; i < 5; i += 1) move(caretAt(SOURCE, "the of^fer"));
    vi.advanceTimersByTime(1000);
    move(caretAt(SOURCE, "the of^fer"));
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(stored(docs.phone)).not.toHaveProperty("markdownEditor");
    leave();
    expect(stored(docs.phone)).toMatchObject({ cursor: null, textCursor: null });
    leave();
    expect(sent).toHaveBeenCalledTimes(2);
    expect(written).not.toHaveBeenCalled();
  });

  it("stays quiet alone and speaks when somebody comes", () => {
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    getMarkdownYText(ydoc).insert(0, "hello");
    const { move } = sender({ ydoc, awareness });
    move(caretAt("hello", "he^llo"));
    vi.advanceTimersByTime(1000);
    expect(awareness.getLocalState()).not.toHaveProperty("textCursor");
    const other = new Awareness(new Y.Doc());
    other.setLocalStateField("user", { id: "maria" });
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [other.clientID]), "wire");
    vi.advanceTimersByTime(200);
    expect(awareness.getLocalState()).toHaveProperty("textCursor.head");
  });
});
