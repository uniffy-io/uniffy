import { remarkStringifyOptionsCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import {
  orderedListSchema,
  orderedListAttr,
  bulletListSchema,
  listItemSchema,
  hardbreakSchema,
  paragraphSchema,
} from "@milkdown/kit/preset/commonmark";
import { imageBlockSchema } from "@milkdown/kit/component/image-block";
import { tableMentionPlugins } from "@/components/editor/plugins/tableMentions";
import { $node, $remark } from "@milkdown/kit/utils";
import type { Parent, Node as UnistNode } from "unist";
import { visit } from "unist-util-visit";

declare module "mdast" {
  interface RootContentMap {
    frontmatter: { type: "frontmatter"; value: string };
  }
}

// Parents that hold blocks. Every other parent of an HTML break holds inline content.
const BLOCK_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);
const IMAGE_RATIO = /^<!--uniffy:image-ratio=(\d+(?:\.\d+)?)-->$/;

export function configureMarkdown(configCtx: Ctx, images = true): void {
  configCtx.update(remarkStringifyOptionsCtx, (options) => ({
    ...options,
    bullet: "-" as const,
    listItemIndent: "one" as const,
    rule: "-" as const,
  }));
  // Persisted Yjs fragments can carry string spread values alongside boolean values.
  for (const listSchema of [orderedListSchema, bulletListSchema, listItemSchema]) {
    configCtx.update(listSchema.key, (original) => (ctx) => {
      const schema = original(ctx);
      return {
        ...schema,
        attrs: {
          ...schema.attrs,
          spread: { ...schema.attrs?.spread, validate: "boolean|string" },
        },
      };
    });
  }
  configCtx.update(orderedListSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    toDOM: (node) => [
      "ol",
      {
        ...ctx.get(orderedListAttr.key)(node),
        start: node.attrs.order,
        "data-spread": node.attrs.spread,
      },
      0,
    ],
    parseMarkdown: {
      match: ({ type, ordered }) => type === "list" && !!ordered,
      runner: (state, node, type) => {
        state
          .openNode(type, { order: node.start ?? 1, spread: node.spread ?? false })
          .next(node.children)
          .closeNode();
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === "ordered_list",
      runner: (state, node) => {
        state
          .openNode("list", undefined, {
            ordered: true,
            start: node.attrs.order,
            spread: node.attrs.spread === true || node.attrs.spread === "true",
          })
          .next(node.content)
          .closeNode();
      },
    },
  }));
  configCtx.update(paragraphSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    toMarkdown: {
      match: (node) => node.type.name === "paragraph",
      runner: (state, node) => {
        state.openNode("paragraph").next(node.content).closeNode();
      },
    },
  }));
  configCtx.update(hardbreakSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    toMarkdown: {
      match: (node) => node.type.name === "hardbreak",
      runner: (state, node) => {
        // Markdown's backslash break cannot represent a break at the end of a paragraph.
        state.addNode(
          node.attrs.isInline ? "text" : "html",
          undefined,
          node.attrs.isInline ? "\n" : "<br />",
        );
      },
    },
  }));
  configCtx.update(bulletListSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    toMarkdown: {
      match: (node) => node.type.name === "bullet_list",
      runner: (state, node) => {
        state
          .openNode("list", undefined, {
            ordered: false,
            spread: node.attrs.spread === true || node.attrs.spread === "true",
          })
          .next(node.content)
          .closeNode();
      },
    },
  }));
  configCtx.update(listItemSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    toMarkdown: {
      match: (node) => node.type.name === "list_item",
      runner: (state, node) => {
        state
          .openNode("listItem", undefined, {
            spread: node.attrs.spread === true || node.attrs.spread === "true",
          })
          .next(node.content)
          .closeNode();
      },
    },
  }));
  if (!images) return;
  configCtx.update(imageBlockSchema.key, (original) => (ctx) => ({
    ...original(ctx),
    attrs: { ...original(ctx).attrs, alt: { default: "", validate: "string" } },
    parseDOM: [
      {
        tag: 'img[data-type="image-block"]',
        getAttrs: (dom) => ({
          src: dom.getAttribute("src") ?? "",
          alt: dom.getAttribute("alt") ?? "",
          caption: dom.getAttribute("caption") ?? "",
          ratio: Number(dom.getAttribute("ratio") ?? 1),
        }),
      },
    ],
    parseMarkdown: {
      match: ({ type }) => type === "image-block",
      runner: (state, node, type) => {
        // Numeric alt values can carry sizes from existing documents. Preserve the alt as well.
        const ratio = Number(node.ratio ?? node.alt);
        state.addNode(type, {
          src: node.url,
          alt: node.alt ?? "",
          caption: node.title ?? "",
          ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1,
        });
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === "image-block",
      runner: (state, node) => {
        state.openNode("paragraph");
        state.addNode("image", undefined, undefined, {
          url: node.attrs.src,
          alt: node.attrs.alt,
          title: node.attrs.caption || null,
        });
        const ratio = Number(node.attrs.ratio);
        if (Number.isFinite(ratio) && ratio > 0 && ratio !== 1) {
          state.addNode("html", undefined, `<!--uniffy:image-ratio=${ratio}-->`);
        }
        state.closeNode();
      },
    },
  }));
}

const markdownDocument = $node("doc", () => ({
  content: "block+",
  parseMarkdown: {
    match: ({ type }) => type === "root",
    runner: (state, node, type) => {
      state.injectRoot(node, type);
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "doc",
    runner: (state, node) => {
      state.openNode("root");
      let end = node.childCount;
      while (
        end > 0 &&
        node.child(end - 1).type.name === "paragraph" &&
        node.child(end - 1).content.size === 0
      )
        end -= 1;
      if (end === 0) state.addNode("paragraph", []);
      for (let index = 0; index < end; index += 1) state.next(node.child(index));
    },
  },
}));

export const frontmatterNode = $node("frontmatter", () => ({
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseDOM: [{ tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],
  toDOM: () => ["pre", { "data-frontmatter": "true" }, ["code", 0]],
  parseMarkdown: {
    match: ({ type }) => type === "frontmatter",
    runner: (state, node, type) => {
      state.openNode(type).addText(String(node.value)).closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "frontmatter",
    runner: (state, node) => {
      state.addNode("frontmatter", undefined, node.textContent);
    },
  },
}));

/** Preserve editor spacing while leaving list and quote whitespace to CommonMark. */
function restoreEmptyParagraphs(tree: Parent, source: string, frontmatterEnd?: number): void {
  const children: Parent["children"] = [];
  // Without front matter the first block has no separator before it.
  let previousEnd = frontmatterEnd ?? 0;
  let separated = frontmatterEnd !== undefined;
  for (const node of tree.children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const gap = source.slice(previousEnd, start);
      if (/^\s*$/.test(gap)) {
        const extraNewlines = (gap.match(/\n/g)?.length ?? 0) - (separated ? 2 : 0);
        for (let count = Math.floor(extraNewlines / 2); count > 0; count -= 1)
          children.push({ type: "paragraph", children: [] } as Parent);
      }
      previousEnd = end;
      separated = true;
    }
    children.push(node);
  }
  tree.children = children;
}

/** The editor itself completes a table without a body or with short rows. That would count as an
 * edit of the person who only opened the document, and it puts the missing cells first. */
function completeTable(table: Parent): void {
  const rows = table.children as Parent[];
  if (rows.length === 1) rows.push({ type: "tableRow", children: [] } as Parent);
  const width = Math.max(...rows.map((row) => row.children.length));
  for (const row of rows)
    while (row.children.length < width)
      row.children.push({ type: "tableCell", children: [] } as Parent);
}

export const preserveMarkdown = $remark(
  "preserveMarkdown",
  () =>
    function () {
      const extensions = this.data("toMarkdownExtensions");
      this.data("toMarkdownExtensions", [
        ...(extensions ?? []),
        {
          handlers: { frontmatter: (node: { value?: unknown }) => String(node.value) },
        },
      ]);
      return (tree: Parent, file: { value: unknown }) => {
        const source = String(file.value);
        const frontmatter = /^(---|\+\+\+)\r?\n[\s\S]*?\r?\n\1(?:\r?\n|$)/.exec(source)?.[0];
        if (frontmatter) {
          tree.children = tree.children.filter(
            (node) => (node.position?.start.offset ?? 0) >= frontmatter.length,
          );
          tree.children.unshift({
            type: "frontmatter",
            value: frontmatter.replace(/\r?\n$/, ""),
          } as UnistNode);
        }
        // Runs before the break rewrite below, which replaces nodes without their positions.
        restoreEmptyParagraphs(tree, source, frontmatter?.replace(/\r?\n$/, "").length);
        visit(tree, (node: UnistNode, index: number | undefined, parent: Parent | undefined) => {
          if (!parent || index === undefined) return;
          const value = (node as { value?: string }).value;
          if (node.type === "html" && /^<br\s*\/?>$/i.test(value ?? "")) {
            parent.children[index] = BLOCK_PARENTS.has(parent.type)
              ? ({ type: "paragraph", children: [{ type: "break" }] } as Parent)
              : { type: "break" };
          }
          if (node.type === "table") completeTable(node as Parent);
          if (node.type !== "paragraph") return;
          const paragraph = node as Parent;
          if (paragraph.children.length === 2 && paragraph.children[0].type === "image") {
            const metadata = paragraph.children[1] as UnistNode & { value?: string };
            const ratio =
              metadata.type === "html" ? IMAGE_RATIO.exec(metadata.value ?? "")?.[1] : undefined;
            if (ratio)
              parent.children[index] = {
                ...paragraph.children[0],
                type: "image-block",
                ratio,
              } as UnistNode;
          }
          const offset = node.position?.start.offset;
          if (parent.type !== "root" || offset === undefined) return;
          const indent = source.slice(source.lastIndexOf("\n", offset - 1) + 1, offset);
          if (/^ {1,3}$/.test(indent)) {
            paragraph.children.unshift({ type: "text", value: indent } as UnistNode);
          }
        });
      };
    },
);

export const markdownPlugins = [
  markdownDocument,
  frontmatterNode,
  ...preserveMarkdown,
  ...tableMentionPlugins,
];
