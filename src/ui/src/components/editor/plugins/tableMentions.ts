import { parserCtx, serializerCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import type { Node } from "@milkdown/prose/model";
import { $ctx, $remark } from "@milkdown/kit/utils";
import { throughFragment } from "@/features/realtime/markdown";

const BRACKETS = /\[\[\[[^[\]|\r\n]+\|[^[\]\r\n]+\]\]\]/g;
const ESCAPE_OR_PIPE = /\\[\\|]|\|/g;
// Symbols like the pipe itself, so emphasis and links beside a stand-in parse as beside a pipe.
const STAND_INS = Array.from({ length: 128 }, (_, index) => String.fromCharCode(0x2980 + index));

interface CoveredMarkdown {
  markdown: string;
  standIn: string;
}

/** Markdown splits a table row at each pipe before it reads the text of a cell. */
function coverPipes(markdown: string): CoveredMarkdown | null {
  const standIn = STAND_INS.find((symbol) => !markdown.includes(symbol));
  if (!standIn) return null;
  const covered = markdown.replace(BRACKETS, (brackets) =>
    brackets.replace(ESCAPE_OR_PIPE, (match) => (match === "|" ? standIn : match)),
  );
  return covered === markdown ? null : { markdown: covered, standIn };
}

function uncoverPipes(value: object, standIn: string): void {
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if (typeof child === "string") record[key] = child.replaceAll(standIn, "|");
    else if (child && typeof child === "object" && key !== "position") uncoverPipes(child, standIn);
  }
}

const wholeMentions = $ctx(true, "wholeMentions");

const wholeMentionsParser = $remark(
  "wholeMentionsParser",
  (ctx) =>
    function () {
      const parse = this.parser;
      if (!parse) return;
      this.parser = (document, file) => {
        const covered = ctx.get(wholeMentions.key) ? coverPipes(document) : null;
        if (!covered) return parse(document, file);
        // A stand-in is as long as a pipe, so positions still point into the source.
        const tree = parse(covered.markdown, file);
        uncoverPipes(tree, covered.standIn);
        return tree;
      };
    },
);

export const tableMentionPlugins = [wholeMentions, ...wholeMentionsParser];

/** Writes `[[[...]]]` markup so that its pipes do not end a table cell. */
export function escapeCellPipes(markup: string, state: { stack: string[] }): string {
  return state.stack.includes("tableCell") ? markup.replaceAll("|", "\\|") : markup;
}

/**
 * Whether `doc` is `markdown` with its mentions split over table cells. Such a document holds
 * nothing of its own and must never be written back over the text.
 */
export function splitsMentions(ctx: Ctx, doc: Node, markdown: string): boolean {
  if (!coverPipes(markdown)) return false;
  const render = (node: Node) => ctx.get(serializerCtx)(throughFragment(node));
  const current = render(doc);
  if (current === render(ctx.get(parserCtx)(markdown))) return false;
  ctx.set(wholeMentions.key, false);
  try {
    return current === render(ctx.get(parserCtx)(markdown));
  } finally {
    ctx.set(wholeMentions.key, true);
  }
}
