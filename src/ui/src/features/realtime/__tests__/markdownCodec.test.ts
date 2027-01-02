import { toBase64 } from "lib0/buffer";
import type { EditorView } from "@milkdown/prose/view";
import { EditorState, TextSelection } from "@milkdown/prose/state";
import { Transform } from "@milkdown/prose/transform";
import { recoveredMarkdown, applyRecoveredMarkdown } from "@/features/realtime/recoveredMarkdown";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Clock, Container, Ctx } from "@milkdown/ctx";
import {
  Editor,
  config,
  init,
  schema,
  parser,
  serializer,
  parserCtx,
  schemaCtx,
  editorViewCtx,
  serializerCtx,
} from "@milkdown/core";
import {
  strongSchema,
  docSchema,
  textSchema,
  paragraphSchema,
  orderedListSchema,
  bulletListSchema,
  listItemSchema,
  hardbreakSchema,
  headingSchema,
  headingIdGenerator,
  codeBlockSchema,
  hrSchema,
  imageSchema,
  inlineCodeSchema,
} from "@milkdown/kit/preset/commonmark";
import {
  remarkGFMPlugin,
  tableCellSchema,
  tableHeaderRowSchema,
  tableHeaderSchema,
  tableRowSchema,
  tableSchema,
} from "@milkdown/kit/preset/gfm";
import { imageBlockSchema, remarkImageBlockPlugin } from "@milkdown/kit/component/image-block";
import { configureMarkdown, markdownPlugins } from "@/components/editor/plugins/markdown";
import { normalizeSerializedMarkdown } from "@/features/realtime/markdown";
import { mentionNode, mentionRemarkPlugin } from "@/components/editor/plugins/mention";
import { splitsMentions } from "@/components/editor/plugins/tableMentions";
import { tagNode, tagRemarkPlugin } from "@/components/editor/plugins/tag";
import * as Y from "yjs";
import { MarkdownReconciler } from "@/features/realtime/markdownReconciliation";
import {
  fragmentToProsemirrorNode,
  getProsemirrorFragment,
  replaceMarkdownYText,
  replaceProsemirrorFragment,
  throughFragment,
} from "@/features/realtime/markdown";

vi.mock("@/components/editor/plugins/tag/TagChip", () => ({ TagChip: () => null }));
vi.mock("@/components/mention", () => ({
  MentionChip: () => null,
  MentionDisplayBridge: () => null,
}));
vi.mock("@/components/editor/plugins/mention/useUrnPreview", () => ({ getResolvedUrl: vi.fn() }));
vi.mock("@/features/rooms/store/roomsThunks", () => ({ openRoomViewer: vi.fn() }));
vi.mock("@/shared/utils/navigation", () => ({ navigateTo: vi.fn(), openInNewTab: vi.fn() }));

const ctx = new Ctx(new Container(), new Clock());
const cleanup: (() => void | Promise<void>)[] = [];

beforeAll(async () => {
  // Milkdown's readiness timers use browser events even when only parsing Markdown.
  const target = new EventTarget();
  vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
  vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
  vi.stubGlobal("dispatchEvent", target.dispatchEvent.bind(target));
  const plugins = [
    init(Editor.make()),
    schema,
    parser,
    serializer,
    config((configCtx) => configureMarkdown(configCtx)),
    headingIdGenerator,
    ...[
      strongSchema,
      docSchema,
      textSchema,
      paragraphSchema,
      orderedListSchema,
      bulletListSchema,
      listItemSchema,
      hardbreakSchema,
      headingSchema,
      codeBlockSchema,
      hrSchema,
      imageSchema,
      imageBlockSchema,
      inlineCodeSchema,
      tableSchema,
      tableHeaderRowSchema,
      tableRowSchema,
      tableHeaderSchema,
      tableCellSchema,
    ].flat(),
    ...remarkGFMPlugin,
    ...markdownPlugins,
    ...remarkImageBlockPlugin,
    tagNode,
    ...tagRemarkPlugin,
    mentionNode,
    ...mentionRemarkPlugin,
  ];
  const handlers = plugins.map((plugin) => plugin(ctx));
  const results = await Promise.all(handlers.map((handler) => handler()));
  for (const result of results) if (result) cleanup.push(result);
});
afterAll(async () => {
  for (const dispose of cleanup.reverse()) await dispose();
  vi.unstubAllGlobals();
});

const parse = (markdown: string) => ctx.get(parserCtx)(markdown)!;
const serialize = (node: ReturnType<typeof parse>) =>
  normalizeSerializedMarkdown(ctx.get(serializerCtx)(node));

describe("editor Markdown fidelity", () => {
  it.each([
    "5. five\n6. six",
    "5. five\n\n6. six",
    "- one\n\n- two",
    "- one\n  - nested\n- two",
    "![diagram alt](/diagram.png)",
    '![diagram alt](/diagram.png "A caption")',
    '![diagram alt](/diagram.png "A caption")<!--uniffy:image-ratio=0.5-->',
    "---\ntitle: Example\nlabels:\n  - release\n---\n\nBody",
    '+++\ntitle = "Example"\n+++\n\nBody',
    "- one\n- two",
    "Fix the #hotfix today",
    "Fix the [[[tag|hotfix]]] today",
    "---\ntitle: test\n---\n\n![body alt](/image.png)",
    "A\n\n\n\nB",
    "A\n\n\n\n\n\nB",
    "\n\nA",
    "# Heading\n\n\n\nA",
    "- one\n- two\n\n\n\nB",
    "```\ncode\n```\n\n\n\nB",
    "---\ntitle: test\n---\n\n\n\nBody",
  ])("preserves %j across repeated parse and serialize", (input) => {
    const output = serialize(parse(input));
    expect(output).toBe(input);
    expect(serialize(parse(output))).toBe(output);
  });

  it.each(["5. five\n6. six", "5. five\n\n6. six", "- one\n- two", "- one\n\n- two"])(
    "reads persisted string list attributes without changing spacing: %j",
    (input) => {
      const editorSchema = ctx.get(schemaCtx);
      const json = JSON.parse(
        JSON.stringify(parse(input).toJSON()).replace(/"spread":(true|false)/g, '"spread":"$1"'),
      );
      const node = editorSchema.nodeFromJSON(json);
      node.check();
      const stored = new Y.Doc();
      const restored = new Y.Doc();
      try {
        replaceProsemirrorFragment(stored, node, "seed");
        Y.applyUpdate(restored, Y.encodeStateAsUpdate(stored));
        const before = Y.encodeStateAsUpdate(restored);
        const recovered = fragmentToProsemirrorNode(getProsemirrorFragment(restored), editorSchema);
        recovered.check();
        expect(serialize(recovered)).toBe(input);
        expect(serialize(parse(serialize(recovered)))).toBe(input);
        expect(Y.encodeStateAsUpdate(restored)).toEqual(before);
      } finally {
        restored.destroy();
        stored.destroy();
      }
    },
  );

  it("retains inline and trailing HTML breaks", () => {
    const doc = parse("line<br>break<br />");
    expect(doc.firstChild?.childCount).toBe(4);
    expect(doc.firstChild?.child(1).type.name).toBe("hardbreak");
    expect(parse(serialize(doc)).toJSON()).toEqual(doc.toJSON());
  });

  it("reads empty paragraphs back, so a preview matches the editor that wrote them", () => {
    const written = parse("A\n\nB");
    const empty = written.type.schema.nodes.paragraph.create();
    const doc = written.type.create(null, [written.child(0), empty, empty, written.child(1)]);
    expect(parse(serialize(doc)).toJSON()).toEqual(doc.toJSON());
  });

  it("leaves one stray blank line and blank lines inside lists alone", () => {
    expect(parse("A\n\n\nB").childCount).toBe(2);
    expect(parse("- one\n\n\n\n- two").childCount).toBe(1);
  });

  it("preserves standalone HTML breaks", () => {
    expect(parse(serialize(parse("<br />"))).firstChild?.firstChild?.type.name).toBe("hardbreak");
  });

  it("preserves leading spaces as content without changing code literals", () => {
    const doc = parse("  leading\n\n```html\n<br />\n```");
    expect(doc.firstChild?.textContent).toBe("  leading");
    expect(parse(serialize(doc)).firstChild?.textContent).toBe("  leading");
    expect(serialize(doc)).toContain("```html\n<br />\n```");
  });

  it("serializes cleared documents without fabricated HTML", () => {
    const doc = parse("text");
    const empty = doc.type.create(null, [
      doc.firstChild!.type.create(),
      doc.firstChild!.type.create(),
    ]);
    expect(serialize(empty)).toBe("");
  });

  it("preserves ratio separately from image alt and caption", () => {
    const doc = parse('![diagram alt](/diagram.png "Caption")<!--uniffy:image-ratio=0.75-->');
    expect(doc.firstChild?.attrs).toMatchObject({
      alt: "diagram alt",
      caption: "Caption",
      ratio: 0.75,
    });
    expect(parse(serialize(doc)).toJSON()).toEqual(doc.toJSON());
  });

  it("keeps numeric image alt text while reading existing resize values", () => {
    const doc = parse("![0.50](/diagram.png)");
    expect(doc.firstChild?.attrs).toMatchObject({ alt: "0.50", ratio: 0.5 });
  });

  it("imports hashtags as text and explicit tag markers as tags", () => {
    expect(parse("#hotfix today").firstChild?.firstChild?.type.name).toBe("text");
    expect(parse("[[[tag|hotfix]]] today").firstChild?.firstChild?.type.name).toBe("tag");
  });

  it("ignores trailing editor placeholders while retaining literal HTML breaks", () => {
    const node = parse("body<br />");
    const withPlaceholder = node.type.create(null, [
      node.firstChild!,
      node.type.schema.nodes.paragraph.create(),
    ]);
    expect(serialize(withPlaceholder)).toBe("body<br />");
  });

  function openEditor(source: string) {
    const doc = new Y.Doc();
    replaceMarkdownYText(doc, source, "seed");
    replaceProsemirrorFragment(doc, parse(source), "seed");
    const read = () => fragmentToProsemirrorNode(getProsemirrorFragment(doc), ctx.get(schemaCtx));
    const reconciler = new MarkdownReconciler(doc, { parse, serialize, read }, () => true);
    const text = doc.getText("markdown");
    text.observe(({ transaction }) => reconciler.observe(transaction, false, true));
    return { doc, read, reconciler, text };
  }

  it.each([
    "* one\n* two\n\n5) five\n6) six\n\nend\n",
    "| Name | State |\n|---|---|\n| one | open |\n\nend",
    "| a | b |\n|:-:|---|\n| 1 |\n| 1 | 2 | 3 |\n\nend",
    "| Who |\n|---|\n| **see [[[Plan|urn:uniffy:content:NOTE:n1]]]** |\n\nend",
    "**see [[[Plan|urn:uniffy:content:NOTE:n1]]]** and __this__\n\nend",
  ])("keeps the source formatting while the editor opens it and people type: %j", (source) => {
    const { doc, read, reconciler, text } = openEditor(source);
    reconciler.flush();
    expect(text.toString()).toBe(source);

    doc.transact(() => text.insert(source.indexOf("end") + 3, " of a text client"), "phone");
    reconciler.flush();
    expect(text.toString()).toBe(source.replace("end", "end of a text client"));

    const before = read();
    const paragraph = before.type.schema.nodes.paragraph;
    const added = paragraph.create(null, before.type.schema.text("typed here"));
    replaceProsemirrorFragment(doc, before.copy(before.content.addToEnd(added)), "user");
    reconciler.flush();
    expect(text.toString()).toBe(source.replace("end", "end of a text client\n\ntyped here"));
    doc.destroy();
  });

  it("keeps the space after a mention while a text client writes beside it", () => {
    const mention = "[[[Plan|urn:uniffy:content:NOTE:n1]]]";
    const { doc, read, reconciler, text } = openEditor(`- ask ${mention}\n- phone`);
    const before = read();
    const ask = before.firstChild!.firstChild!.firstChild!;
    const typed = new Transform(before).insert(
      3 + ask.content.size,
      before.type.schema.text(" "),
    ).doc;
    replaceProsemirrorFragment(doc, typed, "user");
    reconciler.flush();

    doc.transact(() => text.insert(text.length, " writes"), "phone");
    reconciler.reconcile();
    expect(read().firstChild!.firstChild!.firstChild!.lastChild!.text).toBe(" ");
    expect(read().firstChild!.lastChild!.textContent).toBe("phone writes");
    doc.destroy();
  });

  it.each([
    ["a changed cell", (markdown: string) => markdown.replace("| one ", "| one and more ")],
    ["a removed row", (markdown: string) => markdown.replace(/\| two .*\n/, "")],
    ["a removed list", (markdown: string) => markdown.replace(/- a\n- b\n\n/, "")],
    ["an emptied document", () => ""],
  ])("reads as the editor after %s in source of another form", (_, change) => {
    const source = "* a\n* b\n\n|n|s|\n|---|---|\n|one|open|\n|two|done|\n\nend";
    const { doc, read, reconciler, text } = openEditor(source);
    const edited = serialize(throughFragment(parse(change(serialize(read())))));
    expect(edited).not.toBe(serialize(read()));
    replaceProsemirrorFragment(doc, parse(edited), "user");
    reconciler.flush();
    expect(serialize(read())).toBe(edited);
    expect(serialize(throughFragment(parse(text.toString())))).toBe(edited);
    doc.destroy();
  });

  it.each([
    "| a            | b |\n| ------------ | - |\n| one<br />two | x |",
    "## one<br />two",
    "**one<br />two**",
  ])("keeps the text around an HTML break of %j in the shared document", (source) => {
    const node = parse(source);
    expect(() => node.check()).not.toThrow();
    expect(throughFragment(node).textContent).toBe(node.textContent);
    expect(serialize(node)).toBe(source);
  });
});

describe("mentions and tags in tables", () => {
  const anna = "urn:uniffy:content:USER:a1";
  const plan = "urn:uniffy:content:NOTE:n1";
  const table = (...rows: string[][]) => rows.map((cells) => `| ${cells.join(" | ")} |`).join("\n");
  const cellsOf = (markdown: string) => {
    const rows: string[][] = [];
    parse(markdown).descendants((node) => {
      if (!node.type.name.endsWith("_row")) return;
      const cells: string[] = [];
      node.forEach((cell) => {
        const parts: string[] = [];
        cell.descendants((child) => {
          if (child.isText) parts.push(child.text!);
          if (child.type.name === "mention") parts.push(`@${child.attrs.label}=${child.attrs.urn}`);
          if (child.type.name === "tag") parts.push(`#${child.attrs.name}`);
        });
        cells.push(parts.join(""));
      });
      rows.push(cells);
    });
    return rows;
  };

  const escaped = [
    `| Who                                    | What                   |`,
    `| -------------------------------------- | ---------------------- |`,
    `| [[[Anna\\|${anna}]]] | Done [[[tag\\|hotfix]]] |`,
  ].join("\n");

  it("keeps an escaped table the same over repeated reading and writing", () => {
    const once = serialize(parse(escaped));
    expect(once).toBe(escaped);
    expect(serialize(parse(once))).toBe(escaped);
  });

  it("reads plain pipes whole and writes them escaped", () => {
    const plain = escaped.replaceAll("\\|", "|");
    expect(cellsOf(plain)).toEqual([
      ["Who", "What"],
      [`@Anna=${anna}`, "Done #hotfix"],
    ]);
    expect(cellsOf(plain)).toEqual(cellsOf(escaped));
    const written = serialize(parse(plain));
    expect(written).toContain(`[[[Anna\\|${anna}]]]`);
    expect(written).toContain("[[[tag\\|hotfix]]]");
    expect(serialize(parse(written))).toBe(written);
  });

  it("reads mentions in the header, two in one cell, inside marks, and in the last cell", () => {
    const markdown = table(
      [`[[[Anna|${anna}]]]`, "Notes"],
      ["---", "---"],
      [`[[[Anna|${anna}]]] and [[[Plan|${plan}]]]`, "x"],
      ["y", `**see [[[Plan|${plan}]]]**`],
      [`[[[Anna\\|${anna}]]] [[[Plan|${plan}]]]`, `[[[tag|a]]] [[[tag\\|b]]]`],
    );
    const rows = [
      [`@Anna=${anna}`, "Notes"],
      [`@Anna=${anna} and @Plan=${plan}`, "x"],
      ["y", `see @Plan=${plan}`],
      [`@Anna=${anna} @Plan=${plan}`, "#a #b"],
    ];
    expect(cellsOf(markdown)).toEqual(rows);
    expect(cellsOf(serialize(parse(markdown)))).toEqual(rows);
  });

  it("keeps mentions outside of tables unescaped", () => {
    const markdown = `See [[[Anna|${anna}]]] and [[[tag|hotfix]]]\n\n- [[[Plan|${plan}]]]`;
    expect(serialize(parse(markdown))).toBe(markdown);
  });

  it.each([
    "```\n| [[[Anna|urn:x]]] | Done |\n```",
    "```\n| [[[Anna\\|urn:x]]] | Done |\n```",
    "Write `[[[Anna|urn:x]]]` or `[[[Anna\\|urn:x]]]` here",
  ])("leaves code untouched: %j", (markdown) => {
    expect(serialize(parse(markdown))).toBe(markdown);
  });

  it("shows a marker in a code span of a cell as it was typed", () => {
    const markdown = table(["Syntax", "Use"], ["---", "---"], ["`[[[Anna|urn:x]]]`", "mention"]);
    const rows = [
      ["Syntax", "Use"],
      ["[[[Anna|urn:x]]]", "mention"],
    ];
    expect(cellsOf(markdown)).toEqual(rows);
    expect(cellsOf(serialize(parse(markdown)))).toEqual(rows);
  });

  it("splits cells at every other pipe", () => {
    expect(cellsOf(table(["a", "b"], ["---", "---"], ["[[[x]]]", "y]]]"], ["[[[x", "y"]))).toEqual([
      ["a", "b"],
      ["[[[x]]]", "y]]]"],
      ["[[[x", "y"],
    ]);
  });

  it("completes a table without a body and short rows at their end", () => {
    expect(cellsOf(table(["a", "b"], ["---", "---"]))).toEqual([
      ["a", "b"],
      ["", ""],
    ]);
    const markdown = table(["a", "b"], ["---", "---"], ["1"], ["1", "2", "3"]);
    expect(cellsOf(markdown)).toEqual([
      ["a", "b", ""],
      ["1", "", ""],
      ["1", "2", "3"],
    ]);
  });

  it("keeps the spacing between blocks and leading spaces around a mention", () => {
    const markdown = `A [[[Anna|${anna}]]]\n\n\n\nB\n\n  [[[Plan|${plan}]]] C`;
    const doc = parse(markdown);
    expect(doc.childCount).toBe(4);
    expect(parse(serialize(doc)).toJSON()).toEqual(doc.toJSON());
  });

  it("does not touch a character of the document that looks like a stand-in", () => {
    const markdown = `\u2980 \u2981 [[[Anna|${anna}]]]`;
    expect(serialize(parse(markdown))).toBe(markdown);
  });

  it("recognizes a document that holds the text with its mentions split over cells", () => {
    const readSplit = (markdown: string) => {
      ctx.set("wholeMentions", false);
      const doc = parse(markdown);
      ctx.set("wholeMentions", true);
      return throughFragment(doc);
    };
    const inRow = table(["Who", "What"], ["---", "---"], [`[[[Anna|${anna}]]]`, "Done"]);
    const inHeader = table([`[[[Anna|${anna}]]]`, "What"], ["---", "---"], ["a", "b"]);
    for (const markdown of [inRow, inHeader]) {
      const split = readSplit(markdown);
      const { paragraph } = ctx.get(schemaCtx).nodes;
      const edited = split.copy(
        split.content.addToEnd(paragraph.create(null, ctx.get(schemaCtx).text("edited"))),
      );
      expect(splitsMentions(ctx, split, markdown)).toBe(true);
      expect(splitsMentions(ctx, edited, markdown)).toBe(false);
      expect(splitsMentions(ctx, parse(markdown), markdown)).toBe(false);
      expect(cellsOf(markdown).flat()).toContain(`@Anna=${anna}`);
    }
    expect(splitsMentions(ctx, parse("text"), "text")).toBe(false);
  });
});

it("recovers marked and nested rich content as Markdown, including edits ahead of the mirror", () => {
  const doc = new Y.Doc();
  const markdown = "## Heading\n\n**kept bold**\n\n3. first\n4. second";
  replaceProsemirrorFragment(doc, ctx.get(parserCtx)(markdown)!, "user");
  doc.getMap("markdown_mirror").set("active", true);
  doc.getText("markdown").insert(0, "stale mirror");
  const text = recoveredMarkdown(toBase64(Y.encodeStateAsUpdate(doc)), ctx);
  expect(text).toContain("**kept bold**");
  expect(text).toContain("3. first");
  expect(text).not.toContain("<paragraph>");
  expect(text).not.toContain("stale mirror");
  doc.destroy();
});

it("keeps authoritative text including empty text over an inactive rich fragment", () => {
  const doc = new Y.Doc();
  replaceProsemirrorFragment(doc, ctx.get(parserCtx)("obsolete rich content")!, "user");
  doc.getMap("markdown_mirror").set("active", false);
  expect(recoveredMarkdown(toBase64(Y.encodeStateAsUpdate(doc)), ctx)).toBe("");
  doc.getText("markdown").insert(0, "Current source");
  expect(recoveredMarkdown(toBase64(Y.encodeStateAsUpdate(doc)), ctx)).toBe("Current source");
  doc.destroy();
});

it("inserts recovered Markdown at selection and replaces only on explicit replace", () => {
  let state = EditorState.create({
    schema: ctx.get(schemaCtx),
    doc: ctx.get(parserCtx)("Left right")!,
  });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5)));
  const view = {
    isDestroyed: false,
    editable: true,
    get state() {
      return state;
    },
    dispatch: (transaction: Parameters<typeof state.apply>[0]) => {
      state = state.apply(transaction);
    },
    focus: vi.fn(),
  };
  const actions = new Ctx(new Container(), new Clock());
  actions.inject(parserCtx, ctx.get(parserCtx));
  actions.inject(editorViewCtx, view as unknown as EditorView);
  applyRecoveredMarkdown(actions, "**recovered**", false);
  expect(state.doc.textContent).toContain("Left");
  expect(state.doc.textContent).toContain("recovered");
  expect(state.doc.textContent).toContain("right");
  applyRecoveredMarkdown(actions, "Replacement", true);
  expect(state.doc.textContent).toBe("Replacement");
  view.editable = false;
  expect(() => applyRecoveredMarkdown(actions, "Denied", true)).toThrow("Editor is not editable");
  expect(state.doc.textContent).toBe("Replacement");
});
