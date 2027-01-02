import React, { useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";
import { router } from "expo-router";
import { atEnd, draftShelfOf, type DraftShelf } from "@shared/editor/draftShelf";
import { EditorScreen } from "@shared/editor/EditorScreen";
import { useLeaveQuestion } from "@shared/editor/useLeaveQuestion";
import { useTextEditor } from "@shared/editor/useTextEditor";
import { useScreenFocused } from "@shared/hooks/useScreenFocused";
import { focusField } from "@shared/lib/focusField";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { sourceOf } from "@shared/mentions/shownText";
import { seriesKey } from "@shared/realtime/keptTexts";
import { newestText } from "@shared/realtime/liveTexts";
import { docNameOf, type LiveContentType } from "@shared/realtime/useCoEditing";
import { useKeptText } from "@shared/realtime/useKeptText";
import { useAuth } from "@core/providers/AuthContext";

/** An item as the server answered. */
type DescribedItem = {
  id: string;
  description: string;
  canEdit: boolean;
  /** False for a text that is no live document. Then `onSave` gets it on Done. */
  isLive: boolean;
};

/** The page on which the description of a task or an event is written. */
export function DescriptionEditor({
  contentType,
  item,
  readAt,
  allowedAt = readAt,
  state,
  error,
  place,
  placeholder,
  onSave,
  saving = false,
  saved = false,
}: {
  contentType: LiveContentType;
  item: DescribedItem | undefined;
  readAt: number;
  /** When the role of the person was read, if that is another answer. */
  allowedAt?: number;
  state: "loading" | "error" | "ready";
  error: React.ReactNode;
  place: MentionPlace;
  placeholder: string;
  onSave?: (text: string, base: string) => void;
  saving?: boolean;
  saved?: boolean;
}) {
  const { user, organizationId } = useAuth();
  const isFocused = useScreenFocused();
  // A save can make another row of the item, and this page goes on with the one it opened.
  const [opened, setOpened] = useState<{
    organizationId: string;
    id: string;
    isLive: boolean;
    text: string;
  } | null>(null);
  const isLive = opened?.isLive ?? true;
  const editor = useTextEditor({
    contentType,
    contentId: opened?.id,
    isLive,
    enabled: isFocused,
    canEdit: !!item?.canEdit && !saving,
    openedIn: opened?.organizationId ?? null,
    allowedAt,
    answer: item?.description,
    takesFiles: true,
  });
  const { open, edit, isOpen, getSource, coEdit, shown } = editor;
  const { uploads: running, cancel } = editor.uploads;

  useEffect(() => {
    if (isOpen || !item || !organizationId) return;
    const text = item.isLive
      ? newestText(docNameOf(contentType, item.id), item.description, readAt)
      : item.description;
    open(text);
    // The answer comes after the mount, and from here on the text belongs to the person.
    // eslint-disable-next-line react/react-compiler
    setOpened({ organizationId, id: item.id, isLive: item.isLive, text });
  }, [isOpen, item, organizationId, contentType, readAt, open]);

  const base = opened?.text ?? "";
  const source = useMemo(() => (isLive ? base : sourceOf(shown)), [isLive, base, shown]);
  // The web editor adds and drops line breaks at the end, so they are no change.
  const isChanged = isOpen && source.trim() !== base.trim();

  const {
    drafts: kept,
    take,
    drop,
    forget,
  } = useKeptText<{ text: string; base: string }>(
    user?.id && opened && !isLive ? seriesKey(user.id, opened.organizationId, opened.id) : null,
    useMemo(() => (isChanged ? { text: source, base } : null), [isChanged, source, base]),
  );
  // The answer to a save can get lost on its way, and then the description has the draft already.
  useEffect(() => {
    for (const { id, text } of kept) if (text.trim() === base.trim()) void drop(id);
  }, [kept, base, drop]);

  // "Add" on the page leads here, and then there is nothing to read first.
  const startsEmpty = isOpen && base === "";
  const field = editor.input.ref;
  useEffect(() => {
    if (startsEmpty) focusField(field);
  }, [startsEmpty, field]);

  const replaces = !isChanged && running.length === 0;
  const drafts: DraftShelf = isLive
    ? draftShelfOf(coEdit)
    : {
        list: kept,
        insert: async (id) => {
          const draft = kept.find((other) => other.id === id);
          if (!draft) return;
          if (replaces) {
            await take(id, { text: draft.text, base: draft.base });
            open(draft.text);
            // The server joins the draft with what others changed since, and needs its own base.
            setOpened((now) => now && { ...now, text: draft.base });
            return;
          }
          const added = `\n\n${draft.text}`;
          await take(id, { text: getSource().trimEnd() + added, base });
          edit((now) => atEnd(now, added));
        },
        discard: drop,
        closesAfterInsert: true,
        replaces,
      };

  const save = () => onSave?.(getSource(), base);
  const done = async () => {
    if (!(await editor.finish())) return;
    if (isLive || getSource().trim() === base.trim()) {
      router.back();
    } else if (running.length === 0) {
      save();
    } else {
      Alert.alert("Files are not uploaded yet", "Save the description without them?", [
        { text: "Keep editing", style: "cancel" },
        {
          text: "Save without them",
          onPress: () => {
            for (const { id } of running) cancel(id);
            save();
          },
        },
      ]);
    }
  };

  useLeaveQuestion(
    saved ? null : isChanged ? "changes" : running.length > 0 ? "uploads" : null,
    saving,
    forget,
  );
  // Leaving waits for the render that no longer asks.
  useEffect(() => {
    if (!saved) return;
    forget();
    router.back();
  }, [saved, forget]);

  return (
    <EditorScreen
      title="Description"
      editor={editor}
      state={state === "ready" && !isOpen ? "loading" : state}
      error={error}
      note={isLive ? undefined : "Saves on Done"}
      label="Description"
      placeholder={placeholder}
      place={place}
      drafts={drafts}
      onDone={() => void done()}
      busy={saving}
    />
  );
}
