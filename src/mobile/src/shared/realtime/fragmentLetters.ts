import * as Y from "yjs";
import { lastWhere, THING } from "@shared/realtime/markdownLetters";

/** The rich text that the web editor works on, in the same document as the Markdown. */
export const RICH_TEXT_FIELD = "prosemirror";

// The names of the web editor for the blocks that hold words. What else has nothing inside is a thing.
const WORD_BLOCKS = new Set(["paragraph", "heading", "code_block", "frontmatter"]);

type RichBlock = {
  /** Where its letters begin in the whole text. */
  at: number;
  element: Y.XmlElement;
  length: number;
};

/** The letters of the rich text, block by block, as `MarkdownLetters` has them for the Markdown. */
type RichLetters = { text: string; blocks: readonly RichBlock[] };

const hasWords = (element: Y.XmlElement) => WORD_BLOCKS.has(element.nodeName);

function childrenOf(element: Y.XmlElement | Y.XmlFragment): (Y.XmlElement | Y.XmlText)[] {
  return element
    .toArray()
    .filter((child) => child instanceof Y.XmlElement || child instanceof Y.XmlText);
}

function lettersIn(child: Y.XmlElement | Y.XmlText): string {
  if (child instanceof Y.XmlElement) return child.nodeName === "hardbreak" ? "\n" : THING;
  return child
    .toDelta()
    .map(({ insert }: { insert: unknown }) => (typeof insert === "string" ? insert : THING))
    .join("");
}

/** Finds places of the rich text by their letter, and letters by their place. */
export class RichTextPlaces {
  private readonly fragment: Y.XmlFragment;
  private readonly known = new WeakMap<object, string>();
  private letters: RichLetters | null = null;

  constructor(private readonly ydoc: Y.Doc) {
    this.fragment = ydoc.getXmlFragment(RICH_TEXT_FIELD);
    this.fragment.observeDeep((events) => {
      this.letters = null;
      for (const { target } of events) {
        this.known.delete(target);
        if (target.parent) this.known.delete(target.parent);
      }
    });
  }

  read(): RichLetters {
    if (this.letters) return this.letters;
    const blocks: RichBlock[] = [];
    let text = "";
    const visit = (element: Y.XmlElement) => {
      const isBlock = hasWords(element) || element.length === 0;
      if (!isBlock) {
        for (const child of childrenOf(element)) if (child instanceof Y.XmlElement) visit(child);
        return;
      }
      if (blocks.length > 0) text += "\n";
      const letters = this.lettersOf(element);
      blocks.push({ at: text.length, element, length: letters.length });
      text += letters;
    };
    for (const child of childrenOf(this.fragment)) if (child instanceof Y.XmlElement) visit(child);
    this.letters = { text, blocks };
    return this.letters;
  }

  private lettersOf(element: Y.XmlElement): string {
    if (!hasWords(element)) return THING;
    let letters = this.known.get(element);
    if (letters === undefined) {
      letters = childrenOf(element).map(lettersIn).join("");
      this.known.set(element, letters);
    }
    return letters;
  }

  /** The letter behind a place that an editor told. Null when its block is gone. */
  letterAt(place: Y.RelativePosition): number | null {
    const found = Y.createAbsolutePositionFromRelativePosition(place, this.ydoc);
    if (!found) return null;
    const { type, index } = found;
    if (type instanceof Y.XmlText) {
      const element = type.parent;
      if (!(element instanceof Y.XmlElement)) return null;
      const before = childrenOf(element).indexOf(type);
      return before < 0 ? null : this.letterIn(element, before, index);
    }
    if (type instanceof Y.XmlElement && hasWords(type)) return this.letterIn(type, index, 0);
    if (type instanceof Y.XmlElement || type === this.fragment) {
      return this.letterBetween(type as Y.XmlElement | Y.XmlFragment, index);
    }
    return null;
  }

  private letterIn(element: Y.XmlElement, before: number, offset: number): number | null {
    const block = this.read().blocks.find((entry) => entry.element === element);
    if (!block) return null;
    const skipped = childrenOf(element).slice(0, before);
    const letter = skipped.reduce((sum, child) => sum + lettersIn(child).length, 0) + offset;
    return block.at + Math.min(letter, block.length);
  }

  /** In front of a child of a list, a table or the document, or behind the last one. */
  private letterBetween(parent: Y.XmlElement | Y.XmlFragment, index: number): number | null {
    const children = childrenOf(parent);
    const isBehind = index >= children.length;
    let inner = children.at(isBehind ? -1 : index);
    for (;;) {
      if (!(inner instanceof Y.XmlElement)) return null;
      const element = inner;
      const block = this.read().blocks.find((entry) => entry.element === element);
      if (block) return isBehind ? block.at + block.length : block.at;
      inner = childrenOf(element).at(isBehind ? -1 : 0);
    }
  }

  /** The place of a letter as the web editor tells its own. Null for a document without rich text. */
  placeAt(letter: number): Y.RelativePosition | null {
    const { blocks } = this.read();
    if (blocks.length === 0) return null;
    const { at, element, length } = blocks[lastWhere(blocks, (entry) => entry.at <= letter)];
    let offset = Math.min(letter - at, length);
    if (!hasWords(element)) {
      const parent = element.parent as Y.XmlElement | Y.XmlFragment;
      const index = childrenOf(parent).indexOf(element);
      return Y.createRelativePositionFromTypeIndex(parent, index + offset);
    }
    const children = childrenOf(element);
    for (const [i, child] of children.entries()) {
      if (child instanceof Y.XmlText) {
        const size = lettersIn(child).length;
        if (offset <= size) return Y.createRelativePositionFromTypeIndex(child, offset);
        offset -= size;
      } else if (offset === 0) return Y.createRelativePositionFromTypeIndex(element, i);
      else offset -= 1;
    }
    return Y.createRelativePositionFromTypeIndex(element, children.length);
  }
}
