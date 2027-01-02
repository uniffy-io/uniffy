import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Dimensions,
  Keyboard,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { KeyboardEvents, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "@shared/components/AppText";
import { EdgeFade } from "@shared/components/EdgeFade";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { KeyboardSpacer } from "@shared/components/KeyboardSpacer";
import { LoadingState } from "@shared/components/LoadingState";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { useScreenScroll } from "@shared/components/screenState";
import type { DraftShelf } from "@shared/editor/draftShelf";
import { EditorInput } from "@shared/editor/EditorInput";
import { EditorSheets } from "@shared/editor/EditorSheets";
import { EDITOR_TEXT } from "@shared/editor/editorText";
import { FORMAT_BAR_BLOCK, FormatBar, FormatBarSpacer } from "@shared/editor/FormatBar";
import { RemoteCursors } from "@shared/editor/RemoteCursors";
import { UploadList } from "@shared/editor/UploadList";
import { useCaretLine } from "@shared/editor/useCaretLine";
import { useInputHeight } from "@shared/editor/useInputHeight";
import { useSight } from "@shared/editor/useSight";
import type { TextEditor } from "@shared/editor/useTextEditor";
import { useTheme } from "@shared/hooks/useTheme";
import { countWords } from "@shared/lib/countWords";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { useMentionSearch } from "@shared/mentions/mentionSearch";
import { sourceOf } from "@shared/mentions/shownText";
import { PersistenceChip, persistenceCopy } from "@shared/realtime/PersistenceChip";
import { peersLabel, usePeers } from "@shared/realtime/RealtimePresence";
import { RecoveredDrafts, RecoveredDraftsNotice } from "@shared/realtime/RecoveredDrafts";
import { isIOS } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";

/** Of its size, for letters and spaces of a sentence and the rest of a line that stays empty. */
const LETTER_WIDTH = 0.47;

/** For fields above the text, so the tools stay while one of them is written. */
export type HeadFocus = { onFocus: () => void; onBlur: () => void };

/** The page on which a Markdown text is written, with its tools, its sheets and a preview. */
export function EditorScreen({
  title,
  editor,
  state,
  error,
  onRetry,
  head,
  note,
  placeholder,
  label,
  place,
  previewTitle,
  previewOf = sameText,
  drafts,
  onDone,
  busy = false,
}: {
  title: string;
  editor: TextEditor;
  state: "loading" | "error" | "ready";
  error?: React.ReactNode;
  onRetry?: () => void;
  /** Stands above the text and scrolls with it. */
  head?: (focus: HeadFocus) => React.ReactNode;
  /** Says how the text is saved, when that is not by itself. */
  note?: string;
  placeholder: string;
  label: string;
  place: MentionPlace;
  previewTitle?: string;
  previewOf?: (source: string) => string;
  drafts: DraftShelf;
  onDone: () => void;
  busy?: boolean;
}) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const { FieldSuggestions } = useMentionSearch();
  // The header of iOS is transparent and lies over the text.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const topInset = isIOS ? headerHeight : 0;
  const keyboardShown = useKeyboardState((keyboard) => keyboard.isVisible);
  // With a hardware keyboard nothing comes up, and the tools are needed all the same.
  const [inHead, setInHead] = useState(false);
  const { shown, selection, edit, input, inText, writing, editable, coEdit, uploads } = editor;
  const typing = inText || inHead;
  const toolsShown = keyboardShown || typing;

  const [previewMode, setPreviewMode] = useState(false);
  const [draftsOpen, setDraftsOpen] = useState(false);

  // Scroll sync between the raw editor and the rendered preview. Their heights
  // differ (markdown source vs rendered layout), so we carry the position as a
  // fraction and map it onto the other view's content instead of a raw offset.
  const editorScrollRef = useRef<ScrollView>(null);
  const previewScrollRef = useRef<ScrollView>(null);
  const editorScrollY = useRef(0);
  const editorContentH = useRef(0);
  const previewScrollY = useRef(0);
  const previewContentH = useRef(0);
  const viewportH = useRef(0);
  const bodyTop = useRef(0);
  const bodyH = useRef(1);
  const caretLine = useCaretLine();
  const window = useWindowDimensions();
  const followSight = useSight((middle) => {
    const letter = EDITOR_TEXT.fontSize * window.fontScale * LETTER_WIDTH;
    const part = (middle - bodyTop.current) / bodyH.current;
    editor.showSight(part, (window.width - GUTTER * 2) / letter);
  });
  // Taking focus, the body input asks to be revealed. It is as tall as the whole
  // text, so Android resolves that to its end and the line just tapped is
  // carried off-screen - and it re-asks as the keyboard insets settle, so a
  // single corrective scroll loses the race. Instead the offset is pinned for
  // the length of that settling: any scroll the reader did not ask for is
  // undone as it arrives. A real drag clears the pin immediately.
  const scrollPin = useRef<{ y: number; until: number } | null>(null);
  const touchStartY = useRef(0);
  const touchPageY = useRef(0);
  const previewFraction = useRef(0);
  const previewSyncPending = useRef(false);

  // Reads the viewport height through a ref, so it never has to be rebuilt and
  // the handlers that call it keep their identity across renders.
  const scrollFraction = useCallback(
    (offset: number, contentH: number) =>
      Math.min(1, Math.max(0, offset / Math.max(1, contentH - viewportH.current))),
    [],
  );

  // Dismissing the keyboard with the back gesture leaves the input focused, so
  // the tap that brings it back fires no focus event - but the reveal comes
  // again with the keyboard. Pinning on the keyboard itself covers that second
  // route in; the offset is the one recorded when the finger went down.
  const inTextRef = useRef(inText);
  useEffect(() => {
    inTextRef.current = inText;
  }, [inText]);
  useEffect(() => {
    const sub = KeyboardEvents.addListener("keyboardDidShow", ({ height }) => {
      if (!inTextRef.current) return;
      // A line that the keyboard covers moves up until it is above the tools.
      const visible = Dimensions.get("window").height - height - FORMAT_BAR_BLOCK;
      const covered = Math.max(0, touchPageY.current + EDITOR_TEXT.lineHeight - visible);
      const y = touchStartY.current + covered;
      touchStartY.current = y;
      touchPageY.current -= covered;
      scrollPin.current = { y, until: Date.now() + 1500 };
      editorScrollRef.current?.scrollTo({ y, animated: false });
    });
    return () => sub.remove();
  }, []);

  /** Scrolls the line that is written into sight. */
  const showCaret = useCallback(() => {
    requestAnimationFrame(() => {
      const end = bodyTop.current + caretLine() + SPACE.sm;
      const start = end - EDITOR_TEXT.lineHeight * window.fontScale - SPACE.sm * 2 - topInset;
      const lowest = Math.max(0, end - viewportH.current);
      const y = Math.max(lowest, Math.min(editorScrollY.current, Math.max(0, start)));
      if (y === editorScrollY.current) return;
      scrollPin.current = null;
      editorScrollRef.current?.scrollTo({ y, animated: false });
    });
  }, [caretLine, topInset, window.fontScale]);

  const { isAway } = editor;
  useEffect(() => {
    if (!isAway && inTextRef.current) showCaret();
  }, [isAway, showCaret]);

  const togglePreview = useCallback(() => {
    if (!previewMode) {
      // Nothing can be typed there, and the page needs the room.
      Keyboard.dismiss();
      // Entering preview: remember where we are, apply once the preview measures.
      previewFraction.current = scrollFraction(editorScrollY.current, editorContentH.current);
      previewSyncPending.current = true;
    } else {
      // Returning to edit: map the preview position back onto the editor.
      const target =
        scrollFraction(previewScrollY.current, previewContentH.current) *
        Math.max(0, editorContentH.current - viewportH.current);
      editorScrollY.current = target;
      setTimeout(() => editorScrollRef.current?.scrollTo({ y: target, animated: false }), 0);
    }
    setPreviewMode((v) => !v);
  }, [previewMode, scrollFraction]);

  // Only the preview renders the canonical form; computing it per keystroke
  // while the preview is closed is a whole-document pass for nothing.
  const preview = useMemo(
    () => (previewMode ? previewOf(sourceOf(shown)) : ""),
    [previewMode, previewOf, shown],
  );

  const saving = editor.isLive ? persistenceCopy(coEdit.persistence) : null;
  const others = peersLabel(usePeers(coEdit.session));
  const words = countWords(shown.text);
  const inputHeight = useInputHeight(shown.text.length);

  const menu: HeaderMenuSection[] = [
    {
      items: [
        previewMode
          ? { key: "preview", label: "Edit", icon: HEADER_ICONS.edit, onPress: togglePreview }
          : {
              key: "preview",
              label: "Preview",
              icon: HEADER_ICONS.preview,
              onPress: togglePreview,
            },
        ...(drafts.list.length > 0
          ? [
              {
                key: "drafts",
                label: `Recovered drafts (${drafts.list.length})`,
                icon: HEADER_ICONS.drafts,
                onPress: () => setDraftsOpen(true),
              },
            ]
          : []),
      ],
    },
    {
      items: [
        ...(saving
          ? [
              {
                key: "save-state",
                label: saving.label,
                subtitle: saving.title,
                onPress: () => Alert.alert(saving.label, saving.title),
              },
            ]
          : []),
        {
          key: "words",
          label: `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}`,
          disabled: true,
          onPress: () => {},
        },
      ],
    },
  ];

  const isReady = state === "ready";
  const header = (
    <ScreenHeader
      title={title}
      subtitle={
        isReady
          ? [saving?.label ?? note, others && `with ${others}`].filter(Boolean).join(" · ") ||
            undefined
          : undefined
      }
      primary={{ label: "Done", onPress: onDone, busy, disabled: !isReady }}
      menu={isReady ? menu : undefined}
    />
  );

  if (!isReady) {
    return (
      <Screen header={header}>
        <ScreenScroll
          state={state}
          loading={<LoadingState leading="none" />}
          error={error}
          onRetry={onRetry}
        />
      </Screen>
    );
  }

  const textPadding = { paddingTop: topInset + SPACE.lg };
  const aboveTools = isIOS && toolsShown && !previewMode ? FORMAT_BAR_BLOCK : 0;

  return (
    <Screen header={header}>
      {/* The editor stays mounted while previewing, so it keeps its place; the preview
          renders as an overlay on top of it. */}
      <View
        style={[styles.fill, styles.page]}
        onLayout={(e) => {
          viewportH.current = e.nativeEvent.layout.height;
        }}
      >
        <EditorScroll
          ref={editorScrollRef}
          contentContainerStyle={[styles.content, textPadding]}
          contentInset={isIOS ? { bottom: FORMAT_BAR_BLOCK } : undefined}
          scrollIndicatorInsets={{ top: topInset, bottom: isIOS ? FORMAT_BAR_BLOCK : 0 }}
          onTouchStart={(e) => {
            touchPageY.current = e.nativeEvent.pageY;
            touchStartY.current = editorScrollY.current;
            editor.touch.onTouchStart();
          }}
          // Android brings the cursor into sight for each new text of the input, also for one that
          // only others changed.
          scrollsChildToFocus={!isAway}
          onScrollBeginDrag={() => {
            scrollPin.current = null;
            editor.leaveCursor();
          }}
          onTouchMove={() => {
            // A finger that moves is a drag, and a drag is always the reader's
            // own scroll - it outranks any pin still waiting on the keyboard.
            scrollPin.current = null;
          }}
          onTouchEnd={editor.touch.onTouchEnd}
          onScroll={(e) => {
            editorScrollY.current = e.nativeEvent.contentOffset.y;
            followSight(editorScrollY.current, viewportH.current);
            const pin = scrollPin.current;
            if (!pin) return;
            if (Date.now() > pin.until) {
              scrollPin.current = null;
              return;
            }
            if (Math.abs(editorScrollY.current - pin.y) > 4) {
              editorScrollRef.current?.scrollTo({ y: pin.y, animated: false });
            }
          }}
          onContentSizeChange={(_w, h) => {
            editorContentH.current = h;
          }}
        >
          {saving?.alert ? <PersistenceChip state={coEdit.persistence} /> : null}
          <RecoveredDraftsNotice count={drafts.list.length} onPress={() => setDraftsOpen(true)} />
          {head?.({ onFocus: () => setInHead(true), onBlur: () => setInHead(false) })}
          <View
            style={styles.bodyArea}
            onLayout={(e) => {
              bodyTop.current = e.nativeEvent.layout.y;
              bodyH.current = Math.max(1, e.nativeEvent.layout.height);
            }}
          >
            <EditorInput
              editor={editor}
              placeholder={placeholder}
              label={label}
              style={[styles.body, inputHeight.style]}
              onContentHeight={inputHeight.onContentHeight}
              onFocus={() => {
                // Armed here rather than on touch, so that only a tap that lands
                // in the body pins the view - a plain drag never focuses, and must
                // keep scrolling freely. The offset is the one from before the
                // finger went down, since the reveal may already have moved us.
                const y = touchStartY.current;
                scrollPin.current = { y, until: Date.now() + 1500 };
                editorScrollRef.current?.scrollTo({ y, animated: false });
              }}
            />
            {editor.liveSession ? (
              <RemoteCursors
                key={editor.liveSession.sessionId}
                session={editor.liveSession}
                shown={shown}
                spans={input.spans}
              />
            ) : null}
          </View>
        </EditorScroll>

        {previewMode && (
          <EditorScroll
            ref={previewScrollRef}
            style={[StyleSheet.absoluteFill, { backgroundColor: T.pageBg }]}
            contentContainerStyle={[styles.content, textPadding]}
            scrollIndicatorInsets={{ top: topInset }}
            onScroll={(e) => {
              previewScrollY.current = e.nativeEvent.contentOffset.y;
            }}
            onContentSizeChange={(_w, h) => {
              previewContentH.current = h;
              // Land at the editor's position the first time the preview measures.
              if (previewSyncPending.current) {
                previewSyncPending.current = false;
                const target = previewFraction.current * Math.max(0, h - viewportH.current);
                previewScrollY.current = target;
                previewScrollRef.current?.scrollTo({ y: target, animated: false });
              }
            }}
          >
            {previewTitle === undefined ? null : (
              <AppText variant="title1" style={styles.previewTitle}>
                {previewTitle}
              </AppText>
            )}
            <MarkdownRenderer content={preview} place={place} />
          </EditorScroll>
        )}

        {isIOS && toolsShown && !previewMode ? (
          <EdgeFade edge="bottom" height={FORMAT_BAR_BLOCK + SPACE.xxl} />
        ) : null}
      </View>

      {previewMode ? null : (
        <FieldSuggestions
          shown={shown}
          selection={selection}
          edit={edit}
          inputRef={input.ref}
          writing={writing}
          roomBelow={aboveTools}
          onResize={showCaret}
        />
      )}
      <UploadList
        uploads={uploads.uploads}
        onRetry={uploads.retry}
        onCancel={uploads.cancel}
        roomBelow={aboveTools}
      />
      <FormatBarSpacer shown={typing && !previewMode} />
      <KeyboardSpacer rest={insets.bottom} />
      {previewMode ? null : (
        <FormatBar groups={editor.tools} disabled={!editable} shown={toolsShown} />
      )}

      <EditorSheets editor={editor} />
      <RecoveredDrafts
        visible={draftsOpen}
        onClose={() => setDraftsOpen(false)}
        drafts={drafts.list}
        editable={editable}
        replaces={drafts.replaces}
        onRestore={async ({ id }) => {
          await drafts.insert(id);
          if (drafts.closesAfterInsert) setDraftsOpen(false);
        }}
        onDiscard={drafts.discard}
      />
    </Screen>
  );
}

const sameText = (source: string) => source;

/** Scroll view of the text. It manages its own offset, so the system must not adjust it. */
function EditorScroll({
  onScroll,
  ...props
}: React.ComponentProps<typeof ScrollView> & {
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  ref?: React.Ref<ScrollView>;
}) {
  return (
    <ScrollView
      style={styles.fill}
      {...props}
      onScroll={useScreenScroll(onScroll)}
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="none"
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Room for the line that is written, whatever lies below it.
  page: { minHeight: 96 },
  content: { flexGrow: 1, paddingHorizontal: GUTTER, paddingBottom: SPACE.xxl },
  previewTitle: { marginBottom: SPACE.md },
  // A tap anywhere below the text goes into it.
  bodyArea: { flexGrow: 1 },
  body: { flexGrow: 1, padding: 0 },
});
