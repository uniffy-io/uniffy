import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { carryIndex } from "@shared/realtime/carryIndex";
import { RichTextPlaces } from "@shared/realtime/fragmentLetters";
import { getMarkdownYText } from "@shared/realtime/markdownFields";
import { createLetterReader, toLetterPlace, toSourcePlace } from "@shared/realtime/markdownLetters";

/** A selection of a writer. `head` is the end that moves, and both are equal for a cursor. */
export type Caret = { anchor: number; head: number };

/**
 * Where somebody else writes, as places in `TextCursors.source`. `movedAt` tells when the writer
 * last moved or typed.
 */
export type RemoteCursor = Caret & { key: string; name: string; movedAt: number };

export type TextCursors = {
  /** The text that the places belong to. */
  source: string;
  cursors: readonly RemoteCursor[];
};

export const NO_CURSORS: TextCursors = { source: "", cursors: [] };

type Doc = { ydoc: Y.Doc; awareness: Awareness };

/** What writers tell about themselves. It comes from other people, so nothing in it is certain. */
type WriterState = {
  user?: { id?: string | null; name?: string };
  /** The place in the rich text, as the web editor writes and reads it. */
  cursor?: StoredCaret | null;
  /** The place in the Markdown, which two phones share letter for letter. */
  textCursor?: StoredCaret | null;
};
type StoredCaret = { anchor?: unknown; head?: unknown };

// Editors send a move for each key, and one picture a few times a second is enough to follow.
const READ_MS = 60;
const SEND_MS = 120;

function storedCaret(
  caret: Caret,
  placeOf: (index: number) => Y.RelativePosition | null,
): StoredCaret | null {
  const anchor = placeOf(caret.anchor);
  const head = caret.head === caret.anchor ? anchor : placeOf(caret.head);
  return anchor && head
    ? { anchor: Y.relativePositionToJSON(anchor), head: Y.relativePositionToJSON(head) }
    : null;
}

/** Translates between the Markdown of a document and the rich text of the web editor. */
class DocPlaces {
  private readonly rich: RichTextPlaces;
  private readonly lettersOf = createLetterReader();

  constructor(private readonly ydoc: Y.Doc) {
    this.rich = new RichTextPlaces(ydoc);
  }

  get source(): string {
    return getMarkdownYText(this.ydoc).toString();
  }

  store(caret: Caret): Pick<WriterState, "cursor" | "textCursor"> {
    const ytext = getMarkdownYText(this.ydoc);
    const { source } = this;
    const letters = this.lettersOf(source);
    return {
      textCursor: storedCaret(caret, (index) =>
        Y.createRelativePositionFromTypeIndex(ytext, index),
      ),
      cursor: storedCaret(caret, (index) => {
        const letter = toLetterPlace(letters, source, index);
        return letter === null
          ? null
          : this.rich.placeAt(carryIndex(letters.text, this.rich.read().text, letter));
      }),
    };
  }

  read(state: WriterState): Caret | null {
    return (
      this.readCaret(state.textCursor, (place) => {
        const found = Y.createAbsolutePositionFromRelativePosition(place, this.ydoc);
        return found?.type === getMarkdownYText(this.ydoc) ? found.index : null;
      }) ?? this.readCaret(state.cursor, (place) => this.fromRichText(place))
    );
  }

  private fromRichText(place: Y.RelativePosition): number | null {
    const letter = this.rich.letterAt(place);
    if (letter === null) return null;
    const letters = this.lettersOf(this.source);
    return toSourcePlace(letters, carryIndex(this.rich.read().text, letters.text, letter));
  }

  private readCaret(
    stored: StoredCaret | null | undefined,
    indexOf: (place: Y.RelativePosition) => number | null,
  ): Caret | null {
    if (!stored?.anchor || !stored.head) return null;
    try {
      const anchor = indexOf(Y.createRelativePositionFromJSON(stored.anchor));
      const head = indexOf(Y.createRelativePositionFromJSON(stored.head));
      return anchor === null || head === null ? null : { anchor, head };
    } catch {
      return null;
    }
  }
}

// Those who read and who send share one, and it goes away with its document.
const placesOfDocs = new WeakMap<Y.Doc, DocPlaces>();

function placesOf(ydoc: Y.Doc): DocPlaces {
  const places = placesOfDocs.get(ydoc) ?? new DocPlaces(ydoc);
  placesOfDocs.set(ydoc, places);
  return places;
}

const hasCaret = ({ cursor, textCursor }: WriterState) => !!(textCursor ?? cursor);

const changesText = (ydoc: Y.Doc, transaction: Y.Transaction) =>
  transaction.changedParentTypes.has(
    getMarkdownYText(ydoc) as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>,
  );

/** Runs `work` a moment after the first call, and once for all calls until then. */
function createTurn(work: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const request = () => {
    timer ??= setTimeout(() => {
      timer = null;
      work();
    }, ms);
  };
  return { request, cancel };
}

/** Tells where the others write, each person once. Their places move with every edit of the text. */
export function watchCursors(
  { ydoc, awareness }: Doc,
  readerId: string | undefined,
  onChange: (cursors: TextCursors) => void,
): () => void {
  const places = placesOf(ydoc);
  const seen = new Map<number, { stored: string; movedAt: number }>();
  let last = NO_CURSORS;

  const writers = () =>
    [...(awareness.getStates() as Map<number, WriterState>)].filter(
      ([id, state]) =>
        id !== awareness.clientID && hasCaret(state) && !(readerId && state.user?.id === readerId),
    );

  const read = () => {
    const found = new Map<string, RemoteCursor>();
    for (const [id, state] of writers()) {
      const caret = places.read(state);
      if (!caret) continue;
      const key = state.user?.id ?? String(id);
      const movedAt = seen.get(id)?.movedAt ?? 0;
      const other = found.get(key);
      if (other && other.movedAt > movedAt) continue;
      found.set(key, { ...caret, key, name: state.user?.name || "Anonymous", movedAt });
    }
    if (found.size === 0 && last.cursors.length === 0) return;
    last = found.size > 0 ? { source: places.source, cursors: [...found.values()] } : NO_CURSORS;
    onChange(last);
  };
  const turn = createTurn(read, READ_MS);

  const keepMoves = () => {
    const now = Date.now();
    const present = new Map(writers());
    for (const [id, state] of present) {
      const stored = JSON.stringify(state.textCursor ?? state.cursor);
      if (seen.get(id)?.stored !== stored) seen.set(id, { stored, movedAt: now });
    }
    for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
  };
  const onAwareness = () => {
    keepMoves();
    turn.request();
  };
  const onTransaction = (transaction: Y.Transaction) => {
    if (transaction.changed.size === 0 || seen.size === 0) return;
    if (changesText(ydoc, transaction)) {
      // A cursor in front of the same letter is not sent again while its writer types.
      for (const [id, { stored }] of seen) {
        const before = transaction.beforeState.get(id) ?? 0;
        if ((transaction.afterState.get(id) ?? 0) > before) {
          seen.set(id, { stored, movedAt: Date.now() });
        }
      }
    }
    turn.request();
  };

  keepMoves();
  read();
  awareness.on("change", onAwareness);
  ydoc.on("afterTransaction", onTransaction);
  return () => {
    turn.cancel();
    awareness.off("change", onAwareness);
    ydoc.off("afterTransaction", onTransaction);
  };
}

export type CursorSender = {
  /** `source` is the text that the places belong to, which can be ahead of the document. */
  move: (read: () => { source: string; caret: Caret }) => void;
  /** Takes the cursor away for everybody, at once. */
  leave: () => void;
  dispose: () => void;
};

/** Tells the others where this person writes. Only the presence of the document carries it. */
export function createCursorSender({ ydoc, awareness }: Doc): CursorSender {
  const places = placesOf(ydoc);
  let current: Parameters<CursorSender["move"]>[0] | null = null;

  const put = (caret: Pick<WriterState, "cursor" | "textCursor">) => {
    const state = awareness.getLocalState() as WriterState | null;
    if (!state) return;
    const isSame = (["cursor", "textCursor"] as const).every(
      (field) => JSON.stringify(state[field] ?? null) === JSON.stringify(caret[field] ?? null),
    );
    if (!isSame) awareness.setLocalState({ ...state, ...caret });
  };
  const send = () => {
    // Alone in the document nobody looks. Whoever comes makes the presence change, which sends it.
    if (!current || awareness.getStates().size < 2) return;
    const { source, caret } = current();
    const now = places.source;
    put(
      places.store({
        anchor: carryIndex(source, now, caret.anchor, true),
        head: carryIndex(source, now, caret.head, true),
      }),
    );
  };
  const turn = createTurn(send, SEND_MS);

  const onAwareness = ({ added }: { added: number[] }) => {
    if (current && added.length > 0) turn.request();
  };
  // The web editor puts text of a phone into the rich text a moment later, and the place follows.
  const onTransaction = (transaction: Y.Transaction) => {
    if (current && transaction.changed.size > 0) turn.request();
  };
  awareness.on("change", onAwareness);
  ydoc.on("afterTransaction", onTransaction);

  const leave = () => {
    current = null;
    turn.cancel();
    put({ cursor: null, textCursor: null });
  };
  return {
    move: (read) => {
      current = read;
      turn.request();
    },
    leave,
    dispose: () => {
      leave();
      awareness.off("change", onAwareness);
      ydoc.off("afterTransaction", onTransaction);
    },
  };
}
