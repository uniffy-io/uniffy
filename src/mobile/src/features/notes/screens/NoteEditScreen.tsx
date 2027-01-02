import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { TitleInput } from "@shared/components/TitleInput";
import { atEnd, draftShelfOf, type DraftShelf } from "@shared/editor/draftShelf";
import { useCommentOnSelection } from "@shared/comments/useCommentOnSelection";
import { EditorScreen } from "@shared/editor/EditorScreen";
import { caretAt } from "@shared/editor/textChanges";
import { useLeaveQuestion } from "@shared/editor/useLeaveQuestion";
import { useTextEditor } from "@shared/editor/useTextEditor";
import { useScreenFocused } from "@shared/hooks/useScreenFocused";
import { focusField } from "@shared/lib/focusField";
import { userFacingError } from "@shared/lib/userFacingError";
import { sourceOf } from "@shared/mentions/shownText";
import { openRoute } from "@shared/navigation/openRoute";
import { roleCanEdit } from "@shared/permissions/contentRoles";
import { newestText } from "@shared/realtime/liveTexts";
import { docNameOf } from "@shared/realtime/useCoEditing";
import { useAuth } from "@core/providers/AuthContext";
import { useLiveEdits } from "@features/notes/liveEdits";
import { bodyBelowTitle } from "@features/notes/noteOutline";
import { useNewNoteDraft } from "@features/notes/useNewNoteDraft";
import { useNoteAutosave } from "@features/notes/useNoteAutosave";
import { useCreateNote } from "@features/notes/useNoteMutations";
import { useNote } from "@features/notes/useNotes";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

export function NoteEditorScreen() {
  const { noteId, parentId, accessMode, initialTitle, initialContent } = useLocalSearchParams<{
    noteId?: string;
    parentId?: string;
    accessMode?: string;
    initialTitle?: string;
    initialContent?: string;
  }>();
  const { organizationId } = useAuth();
  const isFocused = useScreenFocused();
  const isEditMode = !!noteId;

  const noteQuery = useNote(isEditMode ? noteId : undefined);
  const createNote = useCreateNote();
  const [title, setTitle] = useState("");
  const [initializedIn, setInitializedIn] = useState<string | null>(null);

  // A canvas stores board JSON in `content` and a folder has no body at all;
  // either one loaded here would let the first keystroke autosave markdown over
  // a node that is not a markdown note.
  const isCanvas = noteQuery.data?.nodeType === NodeType.CANVAS;
  const isFolder = noteQuery.data?.nodeType === NodeType.FOLDER;
  useEffect(() => {
    if (!noteId) return;
    if (isCanvas) openRoute(`/notes/${noteId}`);
    else if (isFolder) openRoute(`/notes/folder/${noteId}`);
  }, [isCanvas, isFolder, noteId]);

  const canEditNote = noteQuery.data ? roleCanEdit(noteQuery.data.userRole) : true;
  const comments = useCommentOnSelection(ContentType.NOTE, isEditMode ? noteId : undefined);
  const editor = useTextEditor({
    contentType: "NOTE",
    contentId: noteId,
    isLive: isEditMode && !isCanvas && !isFolder,
    enabled: isFocused,
    // Text typed while the note is created would not be in it.
    canEdit: canEditNote && !createNote.isPending,
    openedIn: initializedIn,
    allowedAt: noteQuery.dataUpdatedAt,
    answer: noteQuery.data?.content,
    takesFiles: true,
    onComment: comments.onComment,
  });
  const { open, edit, shown, getSource, isOpen: initialized, editable, coEdit, uploads } = editor;
  useLiveEdits(noteId, coEdit.session, coEdit.live);

  // Populate fields when editing an existing note, or seed them when a caller
  // pre-fills a new one (a project note opens with the project @-mentioned).
  const lastSavedTitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialized || isCanvas || isFolder || !organizationId) return;
    if (isEditMode) {
      if (!noteId || !noteQuery.data) return;
      // The note arrives from the server after mount, so there is no render-time
      // value to seed from; `initialized` makes this a one-shot hand-off to the
      // editable fields, which the user owns from then on.
      // eslint-disable-next-line react/react-compiler
      setTitle(noteQuery.data.title);
      open(newestText(docNameOf("NOTE", noteId), noteQuery.data.content, noteQuery.dataUpdatedAt));
      lastSavedTitleRef.current = noteQuery.data.title;
      // The query is keyed by organization, so its data is the current organization's.
      setInitializedIn(organizationId);
      return;
    }
    if (initialTitle) setTitle(initialTitle);
    if (initialContent) open(initialContent);
    setInitializedIn(organizationId);
  }, [
    isEditMode,
    noteId,
    noteQuery.data,
    noteQuery.dataUpdatedAt,
    initialized,
    organizationId,
    open,
    initialTitle,
    initialContent,
    isCanvas,
    isFolder,
  ]);

  const { flushTitleSave } = useNoteAutosave({
    noteId,
    title,
    enabled: isEditMode && initialized && editable,
    initializedIn,
    organizationId,
    lastSavedTitleRef,
  });
  const closeSavedNote = async () => {
    flushTitleSave();
    if (await editor.finish()) router.back();
  };

  const { uploads: running, settle, cancel, attachTo, uploadedFiles, adoptFiles } = uploads;
  const [created, setCreated] = useState<{ id?: string } | null>(null);
  const source = useMemo(() => (isEditMode ? "" : sourceOf(shown)), [isEditMode, shown]);
  const edited = title !== (initialTitle ?? "") || source !== (initialContent ?? "");
  const newNote = useNewNoteDraft(
    isEditMode ? null : initializedIn,
    useMemo(
      () => (!isEditMode && edited ? { title, content: source, files: uploadedFiles() } : null),
      [isEditMode, edited, title, source, uploadedFiles],
    ),
  );
  const goOnWith = async (id: string) => {
    const draft = newNote.drafts.find((kept) => kept.id === id);
    if (!draft) return;
    const { whole, added } = await newNote.take(draft, {
      title,
      content: getSource(),
      files: uploadedFiles(),
    });
    adoptFiles(whole.files);
    setTitle(whole.title);
    edit((now) => atEnd(now, added));
  };
  useLeaveQuestion(
    created
      ? null
      : !isEditMode && initialized && edited
        ? "note"
        : running.length > 0
          ? "uploads"
          : null,
    createNote.isPending,
    newNote.forget,
  );
  // Leaving waits for the render that no longer asks.
  useEffect(() => {
    if (!created) return;
    if (created.id) openRoute(`/notes/${created.id}`);
    else router.back();
  }, [created]);

  const createFromEditor = async () => {
    if (createNote.isPending) return;
    settle();
    Keyboard.dismiss();
    try {
      const response = await createNote.mutateAsync({
        title: title || "Untitled",
        content: getSource(),
        parentId,
        accessMode: accessMode ? Number(accessMode) : undefined,
      });
      const id = response.note?.id;
      newNote.forget();
      if (id) await attachTo(id, getSource());
      setCreated({ id });
    } catch (error) {
      Alert.alert(
        "Note not saved",
        userFacingError(
          error,
          "The server could not be reached. Your text is still here, so keep this page open.",
        ),
        [
          { text: "Keep editing", style: "cancel" },
          { text: "Try again", onPress: () => void createFromEditor() },
        ],
      );
    }
  };

  const createWhenUploaded = () => {
    if (running.length === 0) {
      void createFromEditor();
      return;
    }
    Alert.alert("Files are not uploaded yet", "Create the note without them?", [
      { text: "Keep editing", style: "cancel" },
      {
        text: "Create without them",
        onPress: () => {
          for (const { id } of running) cancel(id);
          void createFromEditor();
        },
      },
    ]);
  };

  const previewOf = useCallback((text: string) => bodyBelowTitle(text, title), [title]);
  const drafts: DraftShelf = isEditMode
    ? draftShelfOf(coEdit)
    : { list: newNote.drafts, insert: goOnWith, discard: newNote.drop, closesAfterInsert: true };

  return (
    <>
      <EditorScreen
        title={isEditMode ? "Note" : "New note"}
        editor={editor}
        state={
          !isEditMode || initialized
            ? "ready"
            : noteQuery.isError && !noteQuery.data
              ? "error"
              : "loading"
        }
        onRetry={() => void noteQuery.refetch()}
        head={(focus) => (
          <View style={styles.title}>
            <TitleInput
              {...focus}
              editable={editable}
              value={title}
              onChangeText={setTitle}
              style={styles.titleText}
              placeholder="Title"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => focusField(editor.input.ref, caretAt(0))}
            />
          </View>
        )}
        label="Text"
        placeholder="Start writing"
        place="notes"
        previewTitle={title || "Untitled"}
        previewOf={previewOf}
        drafts={drafts}
        onDone={() => void (isEditMode ? closeSavedNote() : createWhenUploaded())}
        busy={createNote.isPending}
      />
      {comments.sheet}
    </>
  );
}

const styles = StyleSheet.create({
  title: { marginBottom: SPACE.md },
  titleText: { ...TYPE.title1, padding: 0 },
});
