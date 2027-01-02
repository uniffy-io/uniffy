import { ONLY_MARKS, continued } from "@shared/editor/listLines";
import { lineStartOf } from "@shared/lib/lineStart";
import type { Piece, ShownText } from "@shared/mentions/shownText";

/** The part of a closed block that a person writes, and what it is called. */
export type BlockText = { label: string; text: string; multiline?: boolean };

const CAPTION = /(?:[ \t]+"((?:\\.|[^"\\\n])*)")?[ \t]*\)((?:<!--[^>]*-->)?)$/;
const MEDIA_TITLE =
  /^((?:\\?\[){3}(?:video|audio)\\?\|[^[\]|\n]+?)(?:(\\?\|)([^\n]*?))?((?:\\?\]){3})$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const FORMULA = /^(\$\$[ \t]*|[`~]{3,}[^\n]*)\n([\s\S]*?)\n?([ \t>]*)(\$\$|[`~]{3,})[ \t]*$/;
const SHORT_FORMULA = /^\$\$([^\n]+)\$\$$/;

/** The text of a block without the marks of the list or quote it stands in. */
export function blockSource(shown: ShownText, block: Piece): string {
  const lineStart = lineStartOf(shown.text, block.start);
  const before = shown.text.slice(lineStart, block.start);
  const marks = ONLY_MARKS.test(before) ? continued(before).trimEnd() : "";
  return marks ? block.raw.replaceAll(`\n${marks}`, "\n") : block.raw;
}

export function blockText({ kind, raw }: Piece): BlockText | null {
  switch (kind) {
    case "picture": {
      const caption = CAPTION.exec(raw)?.[1] ?? "";
      return { label: "Caption", text: caption.replace(/\\(["\\])/g, "$1") };
    }
    case "video":
    case "audio":
      return { label: "Title", text: MEDIA_TITLE.exec(raw)?.[3] ?? "" };
    case "fence":
      return { label: "Language", text: FENCE.exec(raw)?.[2].trim() ?? "" };
    case "formula": {
      const short = SHORT_FORMULA.exec(raw)?.[1];
      const long = FORMULA.exec(raw)?.[2].replace(/^[ \t]*(?:>[ \t]?)+/gm, "");
      return { label: "Formula", text: (short ?? long ?? "").trim(), multiline: true };
    }
    default:
      return null;
  }
}

/** The source of a block with another text in it. Null when it would be no block any more. */
export function withBlockText({ kind, raw }: Piece, text: string): string | null {
  const line = text.replace(/\s+/g, " ").trim();
  if (kind === "picture") {
    const escaped = line.replace(/["\\]/g, "\\$&");
    const caption = escaped ? ` "${escaped}"` : "";
    return raw.replace(CAPTION, (_match, _caption, size) => `${caption})${size}`);
  }
  if (kind === "video" || kind === "audio") {
    const title = line.replace(/\[/g, "\uFF3B").replace(/\]/g, "\uFF3D");
    return raw.replace(MEDIA_TITLE, (_match, head, pipe, _title, end) =>
      title ? head + (pipe ?? "|") + title + end : head + end,
    );
  }
  if (kind === "fence") {
    return raw.replace(FENCE, (_match, mark) => mark + line.replace(/[`~\s]/g, ""));
  }
  // An empty line would end the formula in a list or a quote.
  const lines = text
    .replaceAll("$$", "")
    .split("\n")
    .filter((each) => each.trim());
  if (kind !== "formula" || lines.length === 0) return null;
  const long = FORMULA.exec(raw);
  if (!long) {
    return lines.length > 1 ? ["$$", ...lines, "$$"].join("\n") : `$$${lines[0].trim()}$$`;
  }
  const [, open, , marks, close] = long;
  return [open, ...lines, close].join(`\n${marks}`);
}
