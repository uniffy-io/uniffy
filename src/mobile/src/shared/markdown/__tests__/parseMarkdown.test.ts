import { describe, expect, it } from "vitest";
import { emitAuthBoundary } from "@core/auth/sessionEvents";
import { headingsOf, mentionsOf, plainText } from "@shared/markdown/markdownTree";
import type { Block, Inline } from "@shared/markdown/markdownTree";
import { createMarkdownReader, parseMarkdown, readHeadings } from "@shared/markdown/parseMarkdown";
import { splitMarkdown } from "@shared/markdown/splitMarkdown";

const BOB = "[[[Bob Smith|urn:uniffy:content:USER:1]]]";
const bob: Inline = { type: "mention", urn: "urn:uniffy:content:USER:1", label: "Bob Smith" };
const text = (value: string): Inline => ({ type: "text", text: value });

const document = (source: string) => parseMarkdown(source, "space");
const message = (source: string) => parseMarkdown(source, "line");

/** Without the parts that are remembered from before. */
function afresh<T>(read: () => T): T {
  emitAuthBoundary(null);
  return read();
}

/** The words of a text that is one paragraph. */
function words(source: string, read = document): Inline[] {
  const blocks = read(source);
  expect(blocks.map((block) => block.type)).toEqual(["paragraph"]);
  return (blocks[0] as Extract<Block, { type: "paragraph" }>).children;
}

/** Blocks as short lines, nested ones with an indent. */
function shape(blocks: readonly Block[], indent = ""): string[] {
  return blocks.flatMap((block): string[] => {
    switch (block.type) {
      case "paragraph":
        return [`${indent}${plainText(block.children)}`];
      case "heading":
        return [`${indent}h${block.level} ${plainText(block.children)}`];
      case "list":
        return block.items.flatMap((item, i) => {
          const mark = item.checked === null ? "" : item.checked ? "[x] " : "[ ] ";
          const [first = "", ...rest] = shape(item.children, `${indent}  `);
          const number = block.start === null ? "-" : `${block.start + i}.`;
          return [`${indent}${number} ${mark}${first.trimStart()}`, ...rest];
        });
      case "quote":
        return [`${indent}>`, ...shape(block.children, `${indent}  `)];
      case "code":
        return [`${indent}code(${block.language}) ${JSON.stringify(block.text)}`];
      default:
        return [`${indent}${block.type}`];
    }
  });
}

describe("line breaks", () => {
  it("joins the lines of a sentence in a document", () => {
    expect(words("one\ntwo")).toEqual([text("one two")]);
    expect(words(`Ask\n${BOB}\nfirst.`)).toEqual([text("Ask "), bob, text(" first.")]);
    expect(shape(document("- a bullet\n  goes on\n- next"))).toEqual([
      "- a bullet goes on",
      "- next",
    ]);
    expect(shape(document("- a bullet\ngoes on"))).toEqual(["- a bullet goes on"]);
  });

  it("keeps them in a message", () => {
    expect(words("one\ntwo", message)).toEqual([text("one"), { type: "break" }, text("two")]);
  });

  it.each(["one  \ntwo", "one\\\ntwo", "one<br />two", "one<br>two"])("breaks %j", (source) => {
    expect(words(source)).toEqual([text("one"), { type: "break" }, text("two")]);
  });

  it("shows a break alone as an empty line", () => {
    expect(document("one\n\n<br />\n\ntwo").map((block) => block.type)).toEqual([
      "paragraph",
      "space",
      "paragraph",
    ]);
  });
});

describe("marks", () => {
  it.each([
    ["**x**", "strong"],
    ["__x__", "strong"],
    ["*x*", "emphasis"],
    ["_x_", "emphasis"],
    ["~~x~~", "strike"],
    ["<u>x</u>", "underline"],
  ])("reads %s", (source, type) => {
    expect(words(source)).toEqual([{ type, children: [text("x")] }]);
  });

  it("nests them", () => {
    expect(words("***x***")).toEqual([
      { type: "emphasis", children: [{ type: "strong", children: [text("x")] }] },
    ]);
    expect(words(`**${BOB}, \`code\` and [link](https://example.com)**`)).toEqual([
      {
        type: "strong",
        children: [
          bob,
          text(", "),
          { type: "code", text: "code" },
          text(" and "),
          { type: "link", url: "https://example.com", children: [text("link")] },
        ],
      },
    ]);
    expect(words(`**${BOB}**s`)).toEqual([{ type: "strong", children: [bob] }, text("s")]);
  });

  it("reads a highlight with its color", () => {
    const mark = `<mark data-color="#60a5fa" style="background-color: rgba(1,2,3,0.35)">`;
    expect(words(`a ${mark}b **c**</mark>`)).toEqual([
      text("a "),
      {
        type: "highlight",
        color: "#60a5fa",
        children: [text("b "), { type: "strong", children: [text("c")] }],
      },
    ]);
  });

  it("shows a tag without its end as it was typed", () => {
    expect(words("a <u>b")).toEqual([text("a <u>b")]);
    expect(words("a</u> b")).toEqual([text("a</u> b")]);
  });

  it("reads escapes and entities", () => {
    expect(words("\\*a\\* \\[b] &amp; c")).toEqual([text("*a* [b] & c")]);
  });
});

describe("links", () => {
  const link = (url: string, name = url): Inline => ({ type: "link", url, children: [text(name)] });

  it("reads every form", () => {
    expect(words("<https://example.com>")).toEqual([link("https://example.com")]);
    expect(words("see https://example.com/a.")).toEqual([
      text("see "),
      link("https://example.com/a"),
      text("."),
    ]);
    expect(words("[a **b**](/notes/1)")).toEqual([
      {
        type: "link",
        url: "/notes/1",
        children: [text("a "), { type: "strong", children: [text("b")] }],
      },
    ]);
    expect(words("[name][1]\n\n[1]: https://example.com")).toEqual([
      link("https://example.com", "name"),
    ]);
  });
});

describe("own syntax", () => {
  it("reads mentions and tags inside of a sentence", () => {
    expect(words(`Hi ${BOB}, see [[[tag|policy]]].`)).toEqual([
      text("Hi "),
      bob,
      text(", see "),
      { type: "tag", name: "policy" },
      text("."),
    ]);
  });

  it("reads an item with the title of a mark as a mention", () => {
    for (const label of ["tag", "video", "toc"]) {
      const urn = "urn:uniffy:content:NOTE:1";
      expect(words(`[[[${label}|${urn}]]]`)).toEqual([{ type: "mention", urn, label }]);
    }
  });

  it("keeps the letters of code", () => {
    expect(words("`[[[tag|inside code]]]`")).toEqual([
      { type: "code", text: "[[[tag|inside code]]]" },
    ]);
    expect(words("`$a_1$`")).toEqual([{ type: "code", text: "$a_1$" }]);
    expect(document(`\`\`\`md\n${BOB}\n\`\`\``)).toEqual([
      { type: "code", language: "md", text: BOB },
    ]);
  });

  it("gives media a block of its own", () => {
    expect(document("[[[video|/api/media/O/F|clip [a].mp4]]]")).toEqual([
      { type: "media", media: { kind: "video", url: "/api/media/O/F", title: "clip [a].mp4" } },
    ]);
    expect(document("[[[audio|/api/media/O/F]]]")).toEqual([
      { type: "media", media: { kind: "audio", url: "/api/media/O/F", title: "" } },
    ]);
    const picture = (title: string, more = {}) => ({
      type: "media",
      media: { kind: "picture", url: "/api/files/O/F", title, ...more },
    });
    expect(document('![alt](/api/files/O/F "Caption")<!--uniffy:image-ratio=0.75-->')).toEqual([
      picture("Caption", { caption: "Caption", scale: 0.75 }),
    ]);
    expect(document("![1.00](/api/files/O/F)")).toEqual([picture("")]);
    expect(document("![0.40](/api/files/O/F)")).toEqual([picture("", { scale: 0.4 })]);
    expect(document("before ![a](/api/files/O/F) after")).toEqual([
      { type: "paragraph", children: [text("before")] },
      picture("a"),
      { type: "paragraph", children: [text("after")] },
    ]);
  });

  it("reads the settings of the contents", () => {
    expect(document("[[[toc|min=3|max=1|style=flat|bullets=disc]]]")).toEqual([
      { type: "contents", contents: { min: 1, max: 3, bullets: "disc" } },
    ]);
    expect(document("[[[toc]]]")).toEqual([
      { type: "contents", contents: { min: 1, max: 4, bullets: "none" } },
    ]);
  });

  it("tells a formula from a price", () => {
    expect(document("$$\nx^2\n\n+ 1\n$$")).toEqual([{ type: "math", text: "x^2\n\n+ 1" }]);
    expect(words("so $a_1 * b_1$ holds")).toEqual([
      text("so "),
      { type: "math", text: "a_1 * b_1" },
      text(" holds"),
    ]);
    for (const prices of [
      "from $5 to $10, or 10$ and 20$",
      "($5) and ($6)",
      "$5k-$10k a year",
      "US$ and CA$",
      "$5/month or 10$",
    ]) {
      expect(words(prices), prices).toEqual([text(prices)]);
    }
    for (const formula of ["x", "x + y", "O(n)", "2n", "a < b", String.raw`\pi`]) {
      expect(words(`so $${formula}$ holds`)[1], formula).toEqual({ type: "math", text: formula });
    }
  });

  it("finds a formula inside of a quote and a list", () => {
    const formula = { type: "math", text: "x^2\n+ 1" };
    expect(document("> so\n>\n> $$\n> x^2\n> + 1\n> $$")).toMatchObject([
      { type: "quote", children: [{ type: "paragraph" }, formula] },
    ]);
    expect(document("- so\n\n  $$\n  x^2\n+ 1\n  $$\n- $$\n  y\n  $$")).toMatchObject([
      {
        type: "list",
        items: [
          { children: [{ type: "paragraph" }, { type: "math" }] },
          { children: [{ type: "math", text: "  y" }] },
        ],
      },
    ]);
    expect(shape(document("> $$\n> x\n\nno end\n\n$$"))).toContain("no end");
  });

  it("reads a block of LaTeX as a formula", () => {
    expect(document("```latex\nx^2\n```")).toEqual([{ type: "math", text: "x^2" }]);
  });

  it("shows settings in front of a document as code", () => {
    expect(shape(document("---\ntitle: A\n---\n\nText"))).toEqual(['code() "title: A"', "Text"]);
  });
});

describe("blocks", () => {
  it("reads headings and rules", () => {
    expect(shape(document("# a\n###### f\n\n---\n\n***\n\nlast\n----"))).toEqual([
      "h1 a",
      "h6 f",
      "rule",
      "rule",
      "h2 last",
    ]);
  });

  it.each(["  ", "   ", "    ", "\t"])("reads a level with an indent of %j", (indent) => {
    const source = [0, 1, 2, 3].map((level) => `${indent.repeat(level)}- ${level}`).join("\n");
    expect(shape(document(source))).toEqual(["- 0", "  - 1", "    - 2", "      - 3"]);
  });

  it("reads every kind of list", () => {
    expect(shape(document("* a\n* b"))).toEqual(["- a", "- b"]);
    expect(shape(document("+ a\n+ b"))).toEqual(["- a", "- b"]);
    expect(shape(document("-\ta"))).toEqual(["- a"]);
    expect(shape(document("3) c\n4) d"))).toEqual(["3. c", "4. d"]);
    expect(shape(document("- [ ] a\n- [X] b"))).toEqual(["- [ ] a", "- [x] b"]);
    expect(shape(document("1. a\n\n   more\n\n   - under\n2. b"))).toEqual([
      "1. a",
      "  more",
      "  - under",
      "2. b",
    ]);
  });

  it("holds blocks in a quote", () => {
    expect(shape(document("> a\n>\n> - b\n>\n> > c\n\nd"))).toEqual([
      ">",
      "  a",
      "  - b",
      "  >",
      "    c",
      "d",
    ]);
  });

  it("reads code", () => {
    expect(shape(document("```ts\na\n\nb\n```"))).toEqual(['code(ts) "a\\n\\nb"']);
    expect(shape(document("~~~\na\n~~~"))).toEqual(['code() "a"']);
    expect(shape(document("    a\n    b"))).toEqual(['code() "a\\nb"']);
    expect(shape(document("```\nnever ends\n\n- a"))).toEqual(['code() "never ends\\n\\n- a"']);
  });

  it("reads tables with alignment and mentions", () => {
    const source = [
      "| a | b | c | d |",
      "| :-- | :-: | --: | --- |",
      `| ${BOB} | ${BOB.split("|").join("\\|")} | \`x\\|y\` | 1 \\| 2 |`,
      "| short |",
    ].join("\n");
    const [table] = document(source) as Extract<Block, { type: "table" }>[];
    expect(table.alignments).toEqual(["left", "center", "right", "left"]);
    expect(table.rows[1]).toEqual([[bob], [bob], [{ type: "code", text: "x|y" }], [text("1 | 2")]]);
    expect(table.rows[2]).toEqual([[text("short")], [], [], []]);
    expect(document("a | b\n--- | ---\n1 | 2")[0].type).toBe("table");
  });

  it("collects footnotes at the end", () => {
    const blocks = document("a[^1] b\n\n[^1]: The note\n\nc");
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "paragraph", "footnotes"]);
    expect((blocks[0] as Extract<Block, { type: "paragraph" }>).children[1]).toEqual({
      type: "footnote",
      label: "1",
    });
  });
});

describe("outline and references", () => {
  it("reads only the headings of the text itself", () => {
    const source = `# A ${BOB}\n\n> ## quoted\n\n\`\`\`\n# code\n\`\`\`\n\n##\n\nB\n---`;
    expect(headingsOf(document(source))).toEqual([
      { level: 1, text: "A Bob Smith" },
      { level: 2, text: "B" },
    ]);
  });

  it("names every target once", () => {
    const source = `- ${BOB}\n\n| ${BOB} |\n| --- |\n| **[[[Note|urn:uniffy:content:NOTE:2]]]** |\n\n\`[[[No|urn:x]]]\` [[[tag|no]]]`;
    expect(mentionsOf(document(source)).map((mention) => mention.label)).toEqual([
      "Bob Smith",
      "Note",
    ]);
  });
});

const LINES = [
  "",
  "",
  "",
  "word",
  "- item",
  "* other",
  "  indented",
  "    far in",
  "\ttab",
  "1. one",
  "  - under",
  "> quote",
  ">",
  "> - a",
  "```",
  "~~~",
  "```js",
  "  ```",
  "- ```",
  "    ```",
  "$$",
  "  $$",
  "- $$",
  "> $$",
  "---",
  "===",
  "# title",
  "| a | b |",
  "| - | - |",
  "<br />",
  "<div>",
  "<!-- note -->",
  "<!--",
  "-->",
  "[a]: /b",
  "[a]",
  BOB,
];

// A fixed row of numbers, so a failure can be repeated.
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe("parts of a text", () => {
  it("mean the same alone as together", () => {
    const next = random(7);
    for (let round = 0; round < 1500; round++) {
      const source = Array.from(
        { length: 2 + Math.floor(next() * 12) },
        () => LINES[Math.floor(next() * LINES.length)],
      ).join("\n");
      // Such a start keeps the text in one part.
      const whole = document(`<?x ?>\n\n${source}`).slice(1);
      if (splitMarkdown(source).length > 1) expect(document(source), source).toEqual(whole);
    }
  });

  it("find what is explained in another part", () => {
    const LINKED = [
      ...LINES,
      "",
      "",
      "",
      "[a]: /b",
      "see [a]",
      "so[^1]",
      "[^1]: note",
      "[^b]: - [ ] c",
    ].concat(["> [^b]", "> [b]: /quoted", "[b] and [^b]", "- [a]: /item", "Plain words."]);
    const next = random(17);
    for (let round = 0; round < 800; round++) {
      const source = Array.from(
        { length: 2 + Math.floor(next() * 14) },
        () => LINKED[Math.floor(next() * LINKED.length)],
      )
        .join("\n")
        .trimEnd();
      expect(message(source), source).toEqual(message(`<?x ?>\n\n${source}`).slice(1));
    }
  });

  it("mean the same when they are plain sentences", () => {
    const WORDS = ["Word", "two", "3", "1.", "2)", "-", "+", "=", "==", "--", "a.b", "a@b.de"]
      .concat(["www.a.de", "http://a.de", "mailto:a", "x*y", "*b*", "it's", "(c)", "Ivan,"])
      .concat(["Иван", "“so”", "5%", "a  b", "c ", "!", "&amp;", "a_b_", "~x~", "q:", "end."]);
    const next = random(5);
    for (let round = 0; round < 500; round++) {
      const source = Array.from(
        { length: 1 + Math.floor(next() * 7) },
        () => WORDS[Math.floor(next() * WORDS.length)] + (next() > 0.8 ? "\n" : " "),
      ).join("");
      for (const read of [document, message]) {
        expect(read(source), source).toEqual(read(`<?x ?>\n\n${source}`).slice(1));
      }
    }
  });

  it("gives an unchanged part the same object", () => {
    const before = document("# One\n\nTwo\n\n- a\n- b\n\nThree");
    const after = document("# One\n\nTwo changed\n\n- a\n- b\n\nThree");
    expect(after.map((block, i) => block === before[i])).toEqual([true, false, true, true]);
  });

  it("mean the same when the parser reads them one by one", () => {
    const next = random(11);
    for (let round = 0; round < 500; round++) {
      const source = Array.from(
        { length: 2 + Math.floor(next() * 12) },
        () => LINES[Math.floor(next() * LINES.length)],
      ).join("\n");
      const together = afresh(() => message(source));
      const alone = afresh(() => splitMarkdown(source).flatMap((part) => message(part)));
      expect(together, source).toEqual(alone);
    }
  });
});

describe("reading a long text from its start", () => {
  const SOURCE = Array.from({ length: 60 }, (_, i) => (i % 9 === 0 ? `## H${i}` : `Text ${i}`))
    .concat("- a\n- b\n- c")
    .join("\n\n");

  it("gives the same blocks as all at once, and stops when there is enough", () => {
    const read = createMarkdownReader(SOURCE, "space");
    const start = read(10);
    expect(start.blocks).toHaveLength(10);
    expect(start.isWhole).toBe(false);
    expect(read(10).blocks).toBe(start.blocks);
    const more = read(25);
    expect(more.blocks.slice(0, 10).every((block, i) => block === start.blocks[i])).toBe(true);
    const all = read(Infinity);
    expect(all.isWhole).toBe(true);
    expect(all.blocks).toEqual(document(SOURCE));
  });

  it("finds its end, also in an empty text and in one of one part", () => {
    expect(createMarkdownReader("", "space")(5)).toEqual({ blocks: [], isWhole: true });
    const read = createMarkdownReader(`a[^1]\n\n${SOURCE}\n\n[^1]: note`, "space");
    expect(read(1).isWhole).toBe(true);
    expect(read(1).blocks.length).toBeGreaterThan(60);
  });

  it("gives a text of more parts than are remembered the same objects again", () => {
    const long = Array.from({ length: 2000 }, (_, i) => `Line ${i}`).join("\n\n");
    const before = document(long);
    expect(document(long).every((block, i) => block === before[i])).toBe(true);
  });
});

describe("readHeadings", () => {
  it("finds what the whole text has", () => {
    const next = random(3);
    for (let round = 0; round < 500; round++) {
      const source = Array.from(
        { length: 2 + Math.floor(next() * 14) },
        () => LINES[Math.floor(next() * LINES.length)],
      ).join("\n");
      const headings = afresh(() => readHeadings(source));
      expect(headings, source).toEqual(afresh(() => headingsOf(document(source))));
    }
    expect(readHeadings("---\n# a\n---\n\n# b").map(({ text }) => text)).toEqual(["b"]);
  });
});
