import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import type { TextInputChangeEvent } from "react-native";
import { blockSource, withBlockText } from "@shared/editor/blockText";
import type { OpenBlock } from "@shared/editor/BlockSheet";
import {
  blockAt,
  deleteBlock,
  findBlock,
  moveBlock,
  partsOf,
  replaceBlock,
  showClosed,
  showNewer,
} from "@shared/editor/closedBlocks";
import { EDITOR_RULES } from "@shared/editor/editorRules";
import { createLooks, placeAtHeight, type Near } from "@shared/editor/looks";
import { useFormatting } from "@shared/editor/useFormatting";
import { useHeldSelection } from "@shared/editor/useHeldSelection";
import { useLateLooks } from "@shared/editor/useLateLooks";
import { isInTable, useTableSheet } from "@shared/editor/useTableSheet";
import { useUploads } from "@shared/editor/useUploads";
import type { PickedFile } from "@shared/files/pickFiles";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { useTheme } from "@shared/hooks/useTheme";
import { focusField } from "@shared/lib/focusField";
import {
  sourceOf,
  toSourceIndex,
  type Piece,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";
import { carryPlaces } from "@shared/mentions/uploadSigns";
import { useMentionInput } from "@shared/mentions/useMentionInput";
import { createCompositionTracker } from "@shared/realtime/composition";
import { persistenceCopy } from "@shared/realtime/PersistenceChip";
import { refusesEdits } from "@shared/realtime/protocol";
import { useCoEditing, type LiveContentType } from "@shared/realtime/useCoEditing";
import { useOwnCursor } from "@shared/realtime/useOwnCursor";
import { useAuth } from "@core/providers/AuthContext";
import { useUniffy } from "@core/providers/UniffyContext";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";

const CONTENT_TYPES: Record<LiveContentType, ContentType> = {
  NOTE: ContentType.NOTE,
  TASK: ContentType.TASK,
  CALENDAR_EVENT: ContentType.CALENDAR_EVENT,
};

/** A cursor that moves this soon after a finger was lifted was placed by it. */
const TAP_MS = 400;
const LONG_PRESS_MS = 350;

/** The platforms also tell where the cursor is after the change. The types leave it out. */
type FieldChange = TextInputChangeEvent["nativeEvent"] & { selection?: TextSelection };

// After a picker the views take longer, and a cursor placed before they show the signs ends up wrong.
const SIGNS_SHOWN_MS = 400;

type TextEditorOptions = {
  /** Counts for a live text and for files. */
  contentType?: LiveContentType;
  /** The item that files are attached to. Undefined until it exists. */
  contentId?: string;
  /** The text is a live document. Any other one is saved by its page. */
  isLive?: boolean;
  /** The page is in front and the text may attach to its document. */
  enabled?: boolean;
  canEdit?: boolean;
  /** The organization the text was opened in, and null until `open` was called. */
  openedIn: string | null;
  /** When the server last said that the person may open the item. */
  allowedAt?: number;
  /** The text of its last answer. */
  answer?: string;
  /** Files of the phone can go into the text. Without it only files of Uniffy can be mentioned. */
  takesFiles?: boolean;
  /** Begins a comment on words of the source. Without it the bar has no button for that. */
  onComment?: (source: string, words: TextSelection) => void;
};

/**
 * A Markdown text while it is written: its input, its tools and its sheets, and the live document
 * behind it. `EditorScreen` shows it as a page, `EditorField` as a field of a form.
 */
export function useTextEditor({
  contentType = "NOTE",
  contentId,
  isLive = false,
  enabled = false,
  canEdit = true,
  openedIn,
  allowedAt,
  answer,
  takesFiles = false,
  onComment,
}: TextEditorOptions) {
  const T = useTheme();
  const { openReferencePicker, openFilePicker } = useUniffy();
  const { organizationId } = useAuth();
  // A switch or a lost grant can leave a page mounted for a moment, and its text may neither show
  // nor go out in another organization.
  const isOpen = openedIn !== null && openedIn === organizationId;

  // The live document needs the field, and the field tells it what a person changed.
  const pushEditRef = useRef<(next: ShownText, from: ShownText) => void>(() => {});
  const {
    shown,
    selection,
    onChangeText,
    onSelectionChange: onFieldSelectionChange,
    edit,
    editByItself,
    load,
    merge,
    getShown,
    getSelection,
    getCursor,
    getSource,
    inputRef,
  } = useMentionInput(
    "",
    useCallback((next: ShownText, from: ShownText) => pushEditRef.current(next, from), []),
    EDITOR_RULES,
  );

  const loaded = useRef<string | null>(null);
  /** Shows the text to go on with. Changes are told apart from this one. */
  const open = useCallback(
    (source: string) => {
      loaded.current = source;
      load(source);
    },
    [load],
  );
  const getLoaded = useCallback(() => loaded.current, []);
  useEffect(() => {
    if (openedIn !== null && !isOpen) loaded.current = null;
  }, [openedIn, isOpen]);

  const [inText, setInText] = useState(false);
  const inTextRef = useRef(false);
  const [composition] = useState(createCompositionTracker);
  const pendingSelection = useRef<TextSelection | null>(null);
  // A key can be answered with the text from before it, and then only the cursor is to be placed.
  const [placing, setPlacing] = useState(0);
  /** Letters in the input, which shows a text of ours only after the next render. */
  const inputLength = useRef(0);
  const { hold, expect, release, accept, keyAt } = useHeldSelection(inputRef);
  const [looks] = useState(createLooks);
  const [near, setNear] = useState<Near>({ index: 0 });
  const caret = selection.start;
  const spans = useMemo(() => looks.paint(shown, T, near, caret), [looks, shown, T, near, caret]);
  const { isLate, typed } = useLateLooks(shown, spans, placing);

  // Rebuild the visible input from the merged doc. The caret lives in the shown
  // text and the remote deltas in the source, so it is converted in, mapped, and
  // converted back.
  const applyRemote = useCallback(
    (source: string, mapIndex: (index: number) => number) => {
      const current = getShown();
      const { start } = getSelection();
      const place = inTextRef.current ? mapIndex(toSourceIndex(current, start)) : null;
      const { shown: next, caret } = carryPlaces(
        current,
        place === null ? showClosed(source) : showNewer(source, current, start, place),
        mapIndex,
        start,
      );
      if (next.text === current.text) {
        merge(next);
        return;
      }
      const selection = { start: caret, end: caret };
      if (inTextRef.current) pendingSelection.current = selection;
      merge(next, selection);
    },
    [merge, getShown, getSelection],
  );

  // Place the caret in the same commit that shows a text that was not typed.
  // Deferred to a timer, iOS keeps it pinned relative to the end of the input
  // until the correction lands.
  useLayoutEffect(() => {
    const growth = shown.text.length - inputLength.current;
    inputLength.current = shown.text.length;
    const selection = pendingSelection.current;
    if (selection === null) return;
    pendingSelection.current = null;
    hold(selection, growth);
  }, [shown, placing, hold]);

  const isComposing = useCallback(() => composition.isComposing(Date.now()), [composition]);
  const coEdit = useCoEditing({
    contentType,
    contentId: isLive ? contentId : undefined,
    enabled: isLive && isOpen && enabled,
    readOnly: !canEdit,
    organizationId: openedIn,
    allowedAt,
    answer,
    getLocalCanonical: getSource,
    getLoadedCanonical: getLoaded,
    applyRemote,
    isComposing,
  });
  const editable = canEdit && !refusesEdits(coEdit.status);
  const { live, scheduleLocalPush, flushLocalPush, applyPendingRemote } = coEdit;

  // The person reads somewhere else than where the cursor is.
  const [isAway, setIsAway] = useState(false);
  const leaveCursor = useCallback(() => {
    if (inTextRef.current) setIsAway(true);
  }, []);

  useEffect(() => {
    pushEditRef.current = (next, from) => {
      setIsAway(false);
      pendingSelection.current = getSelection();
      if (isLive && isOpen && editable) scheduleLocalPush(sourceOf(next), sourceOf(from));
    };
  }, [isLive, isOpen, editable, scheduleLocalPush, getSelection]);

  const onChange = useCallback(
    (e: TextInputChangeEvent) => {
      const { text, selection: after } = e.nativeEvent as FieldChange;
      inputLength.current = text.length;
      keyAt(after?.start);
      composition.textChanged(getShown().text, text, Date.now());
      const pressedAgo = performance.now() - e.timeStamp;
      onChangeText(text, after?.start, Date.now() - pressedAgo);
      // The input places its cursor itself, unless it gets more than was typed.
      pendingSelection.current = getCursor();
      const now = getShown();
      typed(!pendingSelection.current && now.text === text ? now : null, e.timeStamp);
      if (pendingSelection.current) {
        expect(pendingSelection.current);
        setPlacing((count) => count + 1);
      } else release();
    },
    [onChangeText, getShown, getCursor, typed, composition, expect, release, keyAt],
  );

  const blockSheet = useSheetTarget<OpenBlock>();
  const { open: openBlockSheet } = blockSheet;
  const touchedAt = useRef(0);
  const onSelectionChange = useCallback(
    (e: { nativeEvent: { selection: TextSelection } }) => {
      if (!accept(e.nativeEvent.selection)) return;
      const isTap = Date.now() - touchedAt.current < TAP_MS;
      if (isTap) setIsAway(false);
      const { start, end } = e.nativeEvent.selection;
      const current = getShown();
      const block = start === end ? blockAt(current, start) : null;
      if (!block) {
        onFieldSelectionChange(e);
        composition.selectionChanged(start, end);
        return;
      }
      // A cursor never rests inside of a closed block. A tap on one opens it.
      const isBefore = getSelection().start <= block.start;
      const edge = isTap || isBefore ? block.end : block.start;
      const beside = { start: edge, end: edge };
      onFieldSelectionChange({ nativeEvent: { selection: beside } });
      composition.reset();
      hold(beside);
      if (!isTap || !editable) return;
      touchedAt.current = 0;
      Keyboard.dismiss();
      openBlockSheet({
        block,
        preview: previewOf(current, block),
        canMoveUp: moveBlock(current, block, -1) !== null,
        canMoveDown: moveBlock(current, block, 1) !== null,
      });
    },
    [
      onFieldSelectionChange,
      composition,
      accept,
      getShown,
      getSelection,
      hold,
      editable,
      openBlockSheet,
    ],
  );

  const onTouchStart = useCallback(() => {
    release();
    touchedAt.current = Date.now();
  }, [release]);
  const onTouchEnd = useCallback(() => {
    // A finger that rested selects a word and opens nothing.
    const isShort = Date.now() - touchedAt.current < LONG_PRESS_MS;
    touchedAt.current = isShort ? Date.now() : 0;
  }, []);
  const onFocus = useCallback(() => {
    setIsAway(false);
    inTextRef.current = true;
    setInText(true);
  }, []);
  const onBlur = useCallback(() => {
    inTextRef.current = false;
    setInText(false);
    // Blur ends the typing burst and any composition; land the peer
    // edits held back by those gates.
    composition.reset();
    applyPendingRemote();
  }, [composition, applyPendingRemote]);

  const uploads = useUploads({
    contentType: CONTENT_TYPES[contentType],
    contentId,
    shown,
    getShown,
    getSelection,
    merge,
    editByItself,
    isComposing,
  });
  const { add: addFiles, settle: settleUploads } = uploads;
  const insertFiles = useCallback(
    (files: readonly PickedFile[]) => {
      if (files.length === 0) return;
      addFiles(files);
      focusField(inputRef);
      setTimeout(() => hold(getSelection()), SIGNS_SHOWN_MS);
    },
    [addFiles, inputRef, getSelection, hold],
  );

  const liveSession = live ? coEdit.session : null;
  useOwnCursor(liveSession, shown, selection, inText && editable);

  const tableSheet = useTableSheet({
    editable,
    getShown,
    getSource,
    getSelection,
    edit,
    takeRemote: applyPendingRemote,
    push: useCallback(
      (next: string, from: string) => {
        if (!live) return;
        scheduleLocalPush(next, from);
        flushLocalPush();
      },
      [live, scheduleLocalPush, flushLocalPush],
    ),
  });

  const [insertOpen, setInsertOpen] = useState(false);
  const tools = useFormatting({
    shown,
    selection,
    edit,
    bodyRef: inputRef,
    onMention: openReferencePicker,
    onInsert: takesFiles ? () => setInsertOpen(true) : openFilePicker,
    onTable: () => tableSheet.open(),
    inTable: isInTable(shown, selection.start),
    onComment:
      onComment &&
      (() => {
        const now = getShown();
        const { start, end } = getSelection();
        onComment(sourceOf(now), {
          start: toSourceIndex(now, start),
          end: toSourceIndex(now, end),
        });
      }),
  });

  /** False when somebody else changed the block since its sheet opened. */
  const changeBlock = (
    block: Piece,
    change: (now: ShownText, found: Piece) => ShownEdit | null,
  ): boolean => {
    const found = editable ? findBlock(getShown(), block) : null;
    if (!found) return false;
    const next = edit((now, range) => change(now, found) ?? { shown: now, selection: range });
    focusField(inputRef, next);
    return true;
  };

  const showSight = useCallback(
    (part: number, lettersInRow: number) => {
      const index = placeAtHeight(getShown(), part, lettersInRow);
      if (!looks.reach(index)) setNear({ index });
    },
    [looks, getShown],
  );

  const isFinishing = useRef(false);
  /** Stores what is written. False while some of it is in memory only, and then the page stays. */
  const finish = async (): Promise<boolean> => {
    settleUploads();
    if (!isLive) return true;
    if (isFinishing.current) return false;
    isFinishing.current = true;
    flushLocalPush();
    // The background drain finishes server saves once the device copy exists.
    const stored = await coEdit.persistLocally();
    isFinishing.current = false;
    if (!stored) {
      const failed = persistenceCopy("storage_failed");
      Alert.alert(failed.label, failed.title);
    }
    return stored;
  };

  return {
    /** The text on the screen, and what it stands for. */
    shown,
    selection,
    getSource,
    edit,
    open,
    isOpen,
    isLive,
    editable,
    coEdit,
    liveSession,
    finish,
    /** The cursor is in the text and may change it. */
    writing: inText && editable,
    inText,
    input: {
      ref: inputRef,
      spans,
      turn: placing,
      isLate,
      editable,
      onChange,
      onSelectionChange,
      onFocus,
      onBlur,
    },
    /** Tells which place of the input is in sight, as a part of its height. */
    showSight,
    isAway,
    leaveCursor,
    /** For the view around the input, since a tap on a block is told by where the cursor goes. */
    touch: { onTouchStart, onTouchEnd },
    tools,
    uploads,
    sheets: {
      insert: { visible: insertOpen, close: () => setInsertOpen(false), insertFiles },
      block: blockSheet,
      table: tableSheet,
      openTable: (block: Piece) => tableSheet.open(findBlock(getShown(), block)?.start),
      saveBlockText: (block: Piece, text: string) =>
        changeBlock(block, (now, found) => {
          const source = withBlockText(found, text);
          return source === null ? null : replaceBlock(now, found, source);
        }),
      moveBlock: (block: Piece, by: 1 | -1) =>
        changeBlock(block, (now, found) => moveBlock(now, found, by)),
      deleteBlock: (block: Piece) => changeBlock(block, deleteBlock),
    },
  };
}

export type TextEditor = ReturnType<typeof useTextEditor>;

/** What the reading page shows for a block. Contents need the rest of the text. */
function previewOf(shown: ShownText, block: Piece): string {
  if (block.kind === "toc") return "";
  const [first, last = first] = partsOf(shown, block);
  if (first === last) return blockSource(shown, block);
  return `${first.raw}${shown.text.slice(first.end, last.start)}${last.raw}`;
}
