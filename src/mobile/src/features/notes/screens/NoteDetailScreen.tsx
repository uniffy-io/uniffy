import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { ScrollView } from "react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { HeaderHeightContext, StackActions } from "expo-router/react-navigation";
import { SelectionAll } from "phosphor-react-native";
import { AccessLost } from "@shared/components/AccessLost";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { PageTitle } from "@shared/components/PageTitle";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SectionHeader } from "@shared/components/SectionHeader";
import { useTextComments } from "@shared/comments/useTextComments";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { RetryLine } from "@shared/components/RetryLine";
import { Rows } from "@shared/components/Rows";
import { readState } from "@shared/lib/failedRead";
import { roleCanComment, roleCanEdit } from "@shared/permissions/contentRoles";
import { PersistenceChip, persistenceCopy } from "@shared/realtime/PersistenceChip";
import { refusesEdits } from "@shared/realtime/protocol";
import { useShareAction } from "@shared/permissions/useShareAction";
import { useLostAccess } from "@shared/hooks/useLostAccess";
import { useScreenFocused } from "@shared/hooks/useScreenFocused";
import { useTheme } from "@shared/hooks/useTheme";
import { alertFailure, tellIfOffline } from "@shared/lib/alertFailure";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { countWords } from "@shared/lib/countWords";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { formatDateShort, formatRelativeSeconds } from "@shared/lib/dateFormatting";
import { useLiveText } from "@shared/mentions/mentionStore";
import { MentionRow } from "@shared/mentions/MentionRow";
import { useAuth } from "@core/providers/AuthContext";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { MoveNoteSheet } from "@features/notes/components/MoveNoteSheet";
import type { MoveTarget } from "@features/notes/components/MoveNoteSheet";
import { NoteBreadcrumb } from "@features/notes/components/NoteBreadcrumb";
import { NoteGlyph } from "@features/notes/components/NoteGlyph";
import { NoteIconSheet } from "@features/notes/components/NoteIconSheet";
import { NoteOutline } from "@features/notes/components/NoteOutline";
import { bodyBelowTitle, parseHeadings, parseOutgoingMentions } from "@features/notes/noteOutline";
import type { OutgoingMention } from "@features/notes/noteOutline";
import { placementOf } from "@features/notes/noteTree";
import { useEditedAt, useLiveEdits } from "@features/notes/liveEdits";
import { RealtimePresence } from "@shared/realtime/RealtimePresence";
import { useLiveReading } from "@shared/realtime/useLiveReading";
import { useDeleteNote, useUpdateNote } from "@features/notes/useNoteMutations";
import { useNoteBreadcrumb } from "@features/notes/useNotesTree";
import { useNote, useNoteBacklinks } from "@features/notes/useNotes";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { TagPickerSheet } from "@features/tags/components/TagPickerSheet";
import { TagRow } from "@features/tags/components/TagRow";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { isIOS } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

// Leaves the jumped-to heading just below the top edge rather than flush on it.
const HEADING_JUMP_MARGIN = 12;
// More references than this fold behind "Show all".
const REFERENCES_SHOWN = 5;

export function NoteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();
  const T = useTheme();
  const auth = useAuth();
  const headerHeight = React.useContext(HeaderHeightContext) ?? 0;
  const noteQuery = useNote(id);
  const backlinksQuery = useNoteBacklinks(id);
  const backlinks = backlinksQuery.data ?? [];
  const breadcrumb = useNoteBreadcrumb(id);
  const deleteNote = useDeleteNote();
  const updateNote = useUpdateNote();
  const noteUrn = id ? `urn:uniffy:content:NOTE:${id}` : "";
  const isBookmarked = useIsBookmarked(noteUrn).data ?? false;
  const toggleBookmark = useToggleBookmark();
  const share = useShareAction(ContentType.NOTE, noteQuery.data);
  const moveSheet = useSheetTarget<MoveTarget>();
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [tagSheetOpen, setTagSheetOpen] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const headingOffsetsRef = useRef(new Map<number, number>());

  // Folders have their own browser; landing here means a deep link resolved to
  // one, so hand it over rather than rendering a note with no body.
  const nodeType = noteQuery.data?.nodeType;
  useEffect(() => {
    if (nodeType === NodeType.FOLDER && id) {
      navigation.dispatch(StackActions.replace("notes/folder/[id]", { id }));
    }
  }, [nodeType, id, navigation]);

  // Focus-gated because the edit screen stacks on top and attaches the same doc; two attaches of
  // one docName throw in the multiplexer.
  const isFocused = useScreenFocused();
  const canEdit = roleCanEdit(noteQuery.data?.userRole);
  const reading = useLiveReading({
    contentType: "NOTE",
    contentId: id,
    organizationId: auth.organizationId,
    answer: noteQuery.data?.content ?? "",
    readAt: noteQuery.dataUpdatedAt,
    enabled:
      isFocused &&
      nodeType !== undefined &&
      nodeType !== NodeType.FOLDER &&
      nodeType !== NodeType.CANVAS,
    canEdit,
  });
  useLiveEdits(id, reading.session, reading.live);
  const saving =
    canEdit && reading.status !== "access_lost" ? persistenceCopy(reading.persistence) : null;

  // A canvas keeps serialized board JSON in `content`. Rendering it as markdown
  // would dump raw JSON, and opening it in the markdown editor would corrupt the
  // board on the first keystroke, so both paths are closed off here.
  const isCanvas = nodeType === NodeType.CANVAS;
  const note = noteQuery.data;
  const title = note?.title || "Untitled";
  // Peer edits stream into the doc; every markdown consumer below reads the
  // live text so the whole screen tracks the session, not the last fetch.
  const content = isCanvas ? "" : reading.content;
  // Live peer typing re-renders this screen at the read debounce; the full
  // document parses must not re-run on unrelated renders too.
  const body = useMemo(() => bodyBelowTitle(content, title), [content, title]);
  const comments = useTextComments({
    contentType: ContentType.NOTE,
    contentId: note?.id,
    source: content,
    page: body,
    canComment: roleCanComment(note?.userRole),
  });
  const named = useLiveText(content);
  const headings = useMemo(() => parseHeadings(bodyBelowTitle(named, title)), [named, title]);
  const outgoing = useMemo(() => parseOutgoingMentions(named), [named]);
  const length = useMemo(() => {
    const words = countWords(content);
    return `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}, ${content.length.toLocaleString("en-US")} characters`;
  }, [content]);
  const onHeadingLayout = useCallback((index: number, y: number) => {
    headingOffsetsRef.current.set(index, y);
  }, []);

  const jumpToHeading = useCallback(
    (headingIndex: number) => {
      const top = headingOffsetsRef.current.get(headingIndex);
      if (top === undefined) return;
      // The transparent header of iOS covers the first part of the page.
      const covered = isIOS ? headerHeight : 0;
      scrollRef.current?.scrollTo({
        y: Math.max(-covered, top - covered - HEADING_JUMP_MARGIN),
        animated: true,
      });
    },
    [headerHeight],
  );

  const selectedTagIds = note?.tags.map((tag) => tag.id) ?? [];
  const toggleTag = (tagId: string) => {
    if (!note) return;
    const next = selectedTagIds.includes(tagId)
      ? selectedTagIds.filter((other) => other !== tagId)
      : [...selectedTagIds, tagId];
    updateNote.mutate(
      { noteId: note.id, tagIds: next },
      { onError: alertFailure("Could not save", "The tags of the note are unchanged.") },
    );
  };

  const setIcon = (value: string) => {
    if (note) {
      updateNote.mutate(
        { noteId: note.id, icon: { iconType: "emoji", value } },
        { onError: alertFailure("Could not save", "The note kept its icon.") },
      );
    }
    setIconPickerOpen(false);
  };

  const confirmDelete = () => {
    if (!note) return;
    confirmDestructive({
      title: "Delete note",
      message: `"${title}" will move to trash.`,
      onConfirm: () => {
        if (tellIfOffline("Could not delete")) return;
        deleteNote.mutate(placementOf(note));
        navigation.goBack();
      },
    });
  };

  const menu: HeaderMenuSection[] = note
    ? [
        {
          items: [
            bookmarkItem(isBookmarked, () => toggleBookmark.mutate(noteUrn)),
            share.menuItem,
            referenceLinkItem(noteUrn),
          ],
        },
        {
          items: [
            {
              key: "move",
              label: "Move to folder",
              icon: HEADER_ICONS.move,
              onPress: () => moveSheet.open({ note: placementOf(note), noteTitle: note.title }),
            },
            {
              key: "tags",
              label: "Tags",
              icon: HEADER_ICONS.tag,
              onPress: () => setTagSheetOpen(true),
            },
            {
              key: "icon",
              label: "Change icon",
              icon: HEADER_ICONS.icon,
              onPress: () => setIconPickerOpen(true),
            },
          ],
        },
        {
          items: [
            {
              key: "delete",
              label: "Delete",
              icon: HEADER_ICONS.trash,
              destructive: true,
              onPress: confirmDelete,
            },
          ],
        },
      ]
    : [];

  const authorName = note?.ownerInfo?.name || auth.user?.fullName || "Unknown";
  const editedAt = useEditedAt(id, note?.updatedAt?.seconds);

  const isLost = useLostAccess(reading.status, [noteQuery], deleteNote);
  if (isLost) return <AccessLost page="Note" />;

  return (
    <Screen
      header={
        <ScreenHeader
          title={note ? title : "Note"}
          titleOnScroll={!!note || noteQuery.isLoading}
          actions={
            note
              ? [
                  comments.action,
                  ...(isCanvas || !canEdit || refusesEdits(reading.status)
                    ? []
                    : [
                        {
                          key: "edit",
                          label: "Edit",
                          icon: HEADER_ICONS.edit,
                          onPress: () => router.push(`/notes/edit?noteId=${note.id}` as any),
                        },
                      ]),
                ]
              : []
          }
          menu={menu}
        />
      }
    >
      <ScreenScroll
        ref={scrollRef}
        gap={0}
        // What another person writes above the reader does not move the page. This looks at direct
        // children only, so every block of the text has to be one.
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        state={readState(noteQuery)}
        loading={<LoadingState leading="none" />}
        error={
          <NotOpened
            what="note"
            error={noteQuery.error}
            onRetry={() => void noteQuery.refetch()}
            retrying={noteQuery.isRefetching}
          />
        }
      >
        {note ? (
          <>
            <View style={styles.head}>
              <NoteBreadcrumb crumbs={breadcrumb} />
              {note.icon?.value ? (
                <View style={styles.icon}>
                  <NoteGlyph icon={note.icon} size={40} color={T.textDim} />
                </View>
              ) : null}
              <PageTitle>{title}</PageTitle>

              <View style={styles.author}>
                <Avatar name={authorName} size={28} />
                <AppText variant="subhead" weight="medium" numberOfLines={1} style={styles.name}>
                  {authorName}
                </AppText>
                <AppText variant="subhead" tone="secondary" numberOfLines={1} style={styles.edited}>
                  Edited {editedAt ? formatRelativeSeconds(editedAt).toLowerCase() : "just now"}
                </AppText>
                {saving?.alert ? null : (
                  <RealtimePresence session={reading.session} status={reading.status} />
                )}
              </View>

              {saving?.alert ? (
                <View style={styles.block}>
                  <PersistenceChip state={reading.persistence} />
                </View>
              ) : null}

              <TagRow tags={note.tags} onPress={() => setTagSheetOpen(true)} />

              <NoteOutline headings={headings} onJump={jumpToHeading} />
            </View>

            {isCanvas ? (
              <View style={styles.block}>
                <CanvasNotice />
              </View>
            ) : body.trim() ? (
              <MarkdownRenderer
                content={body}
                place="notes"
                blockStyle={styles.block}
                onHeadingLayout={onHeadingLayout}
                onTick={reading.tick}
                onPressHeading={jumpToHeading}
                {...comments.text}
              />
            ) : (
              <AppText tone="secondary" style={styles.block}>
                This note is empty.
              </AppText>
            )}

            <View style={styles.tail}>
              <References mentions={outgoing} />

              {backlinksQuery.isLoadingError ? (
                <RetryLine
                  text="Notes that link here could not be loaded"
                  onRetry={() => void backlinksQuery.refetch()}
                />
              ) : null}
              {backlinks.length > 0 ? (
                <View style={styles.section}>
                  <SectionHeader title="Linked from" count={backlinks.length} />
                  <Rows>
                    {backlinks.map((link) => (
                      <ListRow
                        key={link.id}
                        icon={CONTENT_ICONS.NOTE}
                        title={link.title || "Untitled"}
                        chevron
                        onPress={() => router.push(`/notes/${link.id}` as any)}
                        accessibilityRole="link"
                      />
                    ))}
                  </Rows>
                </View>
              ) : null}

              <ListGroup title="Details" style={styles.section}>
                <ListRow title="Owner" value={authorName} />
                {note.createdAt ? (
                  <ListRow title="Created" value={dayOf(note.createdAt.seconds)} />
                ) : null}
                {editedAt ? <ListRow title="Last edited" value={dayAndTimeOf(editedAt)} /> : null}
                {isCanvas ? null : <ListRow title="Length" value={length} />}
              </ListGroup>
            </View>
          </>
        ) : null}
      </ScreenScroll>

      {comments.sheet}
      {share.sheet}
      <MoveNoteSheet
        target={moveSheet.target}
        visible={moveSheet.visible}
        onClose={moveSheet.close}
      />
      <NoteIconSheet
        visible={iconPickerOpen}
        onClose={() => setIconPickerOpen(false)}
        current={note?.icon?.value}
        onSelect={setIcon}
        onClear={() => setIcon("")}
      />
      <TagPickerSheet
        visible={tagSheetOpen}
        onClose={() => setTagSheetOpen(false)}
        selectedIds={selectedTagIds}
        onToggle={toggleTag}
        busy={updateNote.isPending}
      />
    </Screen>
  );
}

function dayOf(seconds: number): string {
  return formatDateShort(new Date(seconds * 1000).toISOString());
}

function dayAndTimeOf(seconds: number): string {
  const time = new Date(seconds * 1000).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${dayOf(seconds)}, ${time}`;
}

/** What the note mentions, people included. */
function References({ mentions }: { mentions: OutgoingMention[] }) {
  const [all, setAll] = useState(false);
  if (mentions.length === 0) return null;
  const shown = all ? mentions : mentions.slice(0, REFERENCES_SHOWN);
  return (
    <View style={styles.section}>
      <SectionHeader
        title="References"
        count={mentions.length}
        action={
          mentions.length > REFERENCES_SHOWN
            ? { label: all ? "Show less" : "Show all", onPress: () => setAll((open) => !open) }
            : undefined
        }
      />
      <Rows>
        {shown.map((mention) => (
          <MentionRow key={mention.urn} {...mention} />
        ))}
      </Rows>
    </View>
  );
}

function CanvasNotice() {
  const T = useTheme();
  return (
    <View style={[styles.canvas, { backgroundColor: T.surface }]}>
      <SelectionAll size={32} color={T.textDim} />
      <AppText variant="headline">This note is a canvas</AppText>
      <AppText variant="subhead" tone="secondary" style={styles.centered}>
        Open it on a computer to see the board. Comments, sharing and bookmarks work here.
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { paddingHorizontal: GUTTER, marginBottom: -SPACE.sm },
  author: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    marginTop: -SPACE.xs,
  },
  name: { flexShrink: 1 },
  edited: { flexGrow: 1, flexShrink: 0 },
  head: { gap: SPACE.lg, marginBottom: SPACE.lg },
  block: { paddingHorizontal: GUTTER },
  tail: { gap: SPACE.lg, marginTop: SPACE.lg },
  section: { marginTop: SPACE.lg },
  canvas: {
    alignItems: "center",
    gap: SPACE.sm,
    padding: SPACE.xxl,
    borderRadius: RADIUS.card.android,
    borderCurve: "continuous",
  },
  centered: { textAlign: "center" },
});
