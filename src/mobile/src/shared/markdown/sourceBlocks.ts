import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export type Nodes = ReturnType<typeof fromMarkdown>["children"];
export type Node = Nodes[number];

const PARSER = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };

/** The blocks of a text with their places in it. References have to be blanked before. */
export function readBlocks(text: string): Nodes {
  return fromMarkdown(text, PARSER).children;
}

export function rangeOf(node: Node): { start: number; end: number } {
  const { start, end } = node.position ?? {};
  return { start: start?.offset ?? 0, end: end?.offset ?? 0 };
}

/** The innermost block at a place, and whether it stands in a list or a quote. */
export function blockAt(text: string, index: number): { block: Node | null; nested: boolean } {
  let nodes = readBlocks(text);
  let nested = false;
  for (;;) {
    const block = nodes.find((node) => rangeOf(node).start <= index && index <= rangeOf(node).end);
    if (!block) return { block: null, nested };
    if (block.type !== "list" && block.type !== "listItem" && block.type !== "blockquote") {
      return { block, nested };
    }
    nested = true;
    nodes = block.children;
  }
}
