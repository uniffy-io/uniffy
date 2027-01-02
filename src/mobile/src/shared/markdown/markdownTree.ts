import { fileExtension } from "@shared/lib/fileExtension";
import { formulaText } from "@shared/markdown/formulaWords";

export type Media = {
  kind: "picture" | "video" | "audio";
  url: string;
  title: string;
  /** Words a person wrote below a picture. */
  caption?: string;
  /** What a person made of the real size of a picture. */
  scale?: number;
};

export type Contents = {
  min: number;
  max: number;
  bullets: "none" | "disc" | "dash" | "number";
};

export type Inline =
  | { type: "text"; text: string }
  | { type: "break" }
  | { type: "strong" | "emphasis" | "strike" | "underline"; children: Inline[] }
  | { type: "highlight"; color: string; children: Inline[] }
  | { type: "comment"; ids: string[]; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "math"; text: string }
  | { type: "link"; url: string; children: Inline[] }
  | { type: "mention"; urn: string; label: string }
  | { type: "tag"; name: string }
  | { type: "footnote"; label: string }
  | { type: "media"; media: Media };

export type ListItem = {
  /** Null for an item without a box. */
  checked: boolean | null;
  /** Its parts are apart by an empty line. */
  loose: boolean;
  children: Block[];
};

export type Alignment = "left" | "center" | "right";

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "list"; start: number | null; loose: boolean; items: ListItem[] }
  | { type: "quote"; children: Block[] }
  | { type: "code"; language: string; text: string }
  | { type: "math"; text: string }
  | { type: "table"; alignments: Alignment[]; rows: Inline[][][] }
  | { type: "media"; media: Media }
  | { type: "contents"; contents: Contents }
  | { type: "footnotes"; notes: { label: string; children: Block[] }[] }
  | { type: "rule" }
  | { type: "space" };

export type Heading = { level: number; text: string };

export function mediaName({ kind, title, url }: Media): string {
  if (title) return title;
  const file = url.split(/[?#]/)[0].split("/").pop() ?? "";
  if (fileExtension(file)) return file;
  return kind === "picture" ? "Picture" : kind === "video" ? "Video" : "Audio";
}

/** The words a reader sees, on one line. */
export function plainText(nodes: readonly Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
        case "code":
          return node.text;
        case "math":
          return formulaText(node.text);
        case "break":
          return " ";
        case "mention":
          return node.label;
        case "tag":
          return `#${node.name}`;
        case "footnote":
          return "";
        case "media":
          return mediaName(node.media);
        default:
          return plainText(node.children);
      }
    })
    .join("");
}

/** The labels of the footnotes that have a mark in these words. */
export function footnotesIn(nodes: readonly Inline[]): string[] {
  return nodes.flatMap((node) => {
    if (node.type === "footnote") return [node.label];
    return "children" in node ? footnotesIn(node.children) : [];
  });
}

/** Only headings of the text itself, as in the outline of the web app. */
export function headingOf(block: Block): Heading | null {
  if (block.type !== "heading") return null;
  const text = plainText(block.children).trim();
  return text ? { level: block.level, text } : null;
}

export function headingsOf(blocks: readonly Block[]): Heading[] {
  return blocks.flatMap((block) => headingOf(block) ?? []);
}

/** Every mention in reading order, one per target. The first name of a target wins. */
export function mentionsOf(blocks: readonly Block[]): { urn: string; label: string }[] {
  const found = new Map<string, string>();
  const readText = (nodes: readonly Inline[]) => {
    for (const node of nodes) {
      if (node.type === "mention") {
        if (!found.has(node.urn)) found.set(node.urn, node.label);
      } else if ("children" in node) readText(node.children);
    }
  };
  const read = (block: Block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return readText(block.children);
      case "table":
        return block.rows.forEach((row) => row.forEach(readText));
      case "quote":
        return block.children.forEach(read);
      case "list":
        return block.items.forEach((item) => item.children.forEach(read));
      case "footnotes":
        return block.notes.forEach((note) => note.children.forEach(read));
    }
  };
  blocks.forEach(read);
  return [...found].map(([urn, label]) => ({ urn, label }));
}
