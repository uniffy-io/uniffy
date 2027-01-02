import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { DownloadSimple, PencilSimple } from "phosphor-react-native";
import { AccessLost } from "@shared/components/AccessLost";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { useScreenState } from "@shared/components/screenState";
import { useCommentsAction } from "@shared/comments/useCommentsAction";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { readState } from "@shared/lib/failedRead";
import { useShareAction } from "@shared/permissions/useShareAction";
import { useDirectory } from "@shared/directory/useDirectory";
import { useLostAccess } from "@shared/hooks/useLostAccess";
import { useReadOnReturn } from "@shared/hooks/useReadOnReturn";
import { useTheme } from "@shared/hooks/useTheme";
import { alertFailure, sendOrRetry, tellIfOffline } from "@shared/lib/alertFailure";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { formatDateShort } from "@shared/lib/dateFormatting";
import { fileExtension } from "@shared/lib/fileExtension";
import { useAuth } from "@core/providers/AuthContext";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { FileDescriptionSheet } from "@features/files/components/FileDescriptionSheet";
import { FilePreview } from "@features/files/components/FilePreview";
import { FileVersionsSheet } from "@features/files/components/FileVersionsSheet";
import { mediaFacts, typeName } from "@features/files/fileFacts";
import type { FileFact } from "@features/files/fileFacts";
import { useFileDownload } from "@features/files/useFileDownload";
import { useDeleteFile, useUpdateFile } from "@features/files/useFileMutations";
import { useFile } from "@shared/media/useFile";
import { usePreviewHeight } from "@features/files/usePreviewHeight";
import { PHOTO_RATIO } from "@shared/media/shapes";
import { TagPickerSheet } from "@features/tags/components/TagPickerSheet";
import { TagRow } from "@features/tags/components/TagRow";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { GUTTER, SPACE } from "@theme/tokens";

// A photo carries dozens of fields, the first ones are those people look for.
const CAMERA_FACTS_SHOWN = 12;
const GAP = SPACE.xl;

export function FileDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();
  const auth = useAuth();
  const [renameOpen, setRenameOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const fileQuery = useFile(id);
  useReadOnReturn(fileQuery, "stale");
  const file = fileQuery.data;
  const ownerIds = useMemo(() => (file ? [file.ownerId] : []), [file]);
  const directory = useDirectory(ownerIds);
  const owner = file && (file.ownerInfo?.name || directory.byId.get(file.ownerId)?.name);
  const deleteFile = useDeleteFile();
  const updateFile = useUpdateFile();
  const download = useFileDownload();
  const isBookmarked = useIsBookmarked(file?.urn ?? "").data ?? false;
  const toggleBookmark = useToggleBookmark();
  const comments = useCommentsAction(ContentType.FILE, file?.id);
  const share = useShareAction(ContentType.FILE, file);

  const selectedTagIds = file?.tagObjects.map((tag) => tag.id) ?? [];
  const toggleTag = (tagId: string) => {
    if (!file) return;
    const next = selectedTagIds.includes(tagId)
      ? selectedTagIds.filter((other) => other !== tagId)
      : [...selectedTagIds, tagId];
    updateFile.mutate(
      { fileId: file.id, tagIds: next },
      { onError: alertFailure("Could not save", "The tags of the file are unchanged.") },
    );
  };

  const submitRename = (name: string) => {
    if (!file) return;
    updateFile.mutate(
      { fileId: file.id, filename: name },
      {
        onSuccess: () => setRenameOpen(false),
        onError: alertFailure("Could not rename", "The file kept its name."),
      },
    );
  };

  const saveDescription = (description: string) => {
    if (!file) return;
    sendOrRetry(
      async () => {
        await updateFile.mutateAsync({ fileId: file.id, description });
        setDescriptionOpen(false);
      },
      "Could not save",
      "The description was not saved.",
    );
  };

  const confirmDelete = () => {
    if (!file) return;
    confirmDestructive({
      title: "Delete file",
      message: `"${file.filename}" will move to trash.`,
      onConfirm: () => {
        if (tellIfOffline("Could not delete")) return;
        deleteFile.mutate(file.id);
        navigation.goBack();
      },
    });
  };

  const isLost = useLostAccess("idle", [fileQuery], deleteFile);
  if (isLost) return <AccessLost page="File" />;

  const saving = !!file && download.isBusy(file.id);
  const menu: HeaderMenuSection[] = file
    ? [
        {
          items: [
            {
              key: "send",
              label: "Send a copy",
              icon: HEADER_ICONS.sendCopy,
              disabled: saving,
              onPress: () => void download.saveOrShare(file.id, file.filename, file.mimeType),
            },
            bookmarkItem(isBookmarked, () => toggleBookmark.mutate(file.urn)),
            referenceLinkItem(`urn:uniffy:content:FILE:${file.id}`),
          ],
        },
        {
          items: [
            {
              key: "rename",
              label: "Rename",
              icon: HEADER_ICONS.rename,
              onPress: () => setRenameOpen(true),
            },
            {
              key: "tags",
              label: "Tags",
              icon: HEADER_ICONS.tag,
              onPress: () => setTagsOpen(true),
            },
            {
              key: "description",
              label: "Description",
              icon: HEADER_ICONS.description,
              onPress: () => setDescriptionOpen(true),
            },
            {
              key: "versions",
              label: "Version history",
              icon: HEADER_ICONS.history,
              onPress: () => setVersionsOpen(true),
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

  return (
    <Screen
      header={
        <ScreenHeader
          title={file?.filename ?? "File"}
          titleOnScroll={!!file || fileQuery.isLoading}
          actions={file ? [comments.action, share.action] : []}
          menu={menu}
        />
      }
    >
      <ScreenScroll
        gap={GAP}
        contentContainerStyle={styles.page}
        state={readState(fileQuery)}
        loading={<LoadingFile />}
        error={
          <NotOpened
            what="file"
            error={fileQuery.error}
            onRetry={() => void fileQuery.refetch()}
            retrying={fileQuery.isRefetching}
          />
        }
      >
        {file ? (
          <>
            <FilePreview
              fileId={file.id}
              filename={file.filename}
              mimeType={file.mimeType}
              ext={file.ext}
              version={file.version}
              organizationId={auth.organizationId ?? ""}
              size={file.metadata}
            />
            <FileName name={file.filename} />
            <AppText variant="subhead" tone="secondary" style={styles.facts}>
              {`${file.size}, added ${formatDateShort(file.createdAt)}`}
            </AppText>
            <View style={styles.inset}>
              <Button
                full
                label="Download"
                icon={DownloadSimple}
                busy={saving}
                onPress={() => void download.saveToDevice(file.id, file.filename, file.mimeType)}
              />
            </View>
            <TagRow tags={file.tagObjects} onPress={() => setTagsOpen(true)} />

            <ListGroup title="Description">
              <ListRow
                title={file.description || "Add a description"}
                titleLines={0}
                muted={!file.description}
                chevron
                accessibilityHint="Edits the description"
                onPress={() => setDescriptionOpen(true)}
              />
            </ListGroup>

            <ListGroup title="Details">
              {owner ? <ListRow title="Owner" value={owner} /> : null}
              <ListRow title="Type" value={typeName(file.ext, file.mimeType)} />
              <FactRows facts={mediaFacts(file.metadata)} />
              <ListRow title="Changed" value={formatDateShort(file.editedAt)} />
              <ListRow
                title="Version"
                value={String(file.version)}
                chevron
                accessibilityHint="Opens the version history"
                onPress={() => setVersionsOpen(true)}
              />
            </ListGroup>

            <CameraFacts exif={file.metadata?.exif ?? {}} />
          </>
        ) : null}
      </ScreenScroll>

      {comments.sheet}
      {share.sheet}
      <NamePromptSheet
        visible={renameOpen}
        title="Rename file"
        cta="Rename"
        icon={PencilSimple}
        initialName={file?.filename}
        lockedSuffix={file ? fileExtension(file.filename) : ""}
        pending={updateFile.isPending}
        onClose={() => setRenameOpen(false)}
        onSubmit={submitRename}
      />
      <TagPickerSheet
        visible={tagsOpen}
        onClose={() => setTagsOpen(false)}
        selectedIds={selectedTagIds}
        onToggle={toggleTag}
        busy={updateFile.isPending}
      />
      <FileDescriptionSheet
        visible={descriptionOpen}
        description={file?.description ?? ""}
        onClose={() => setDescriptionOpen(false)}
        onSave={saveDescription}
        saving={updateFile.isPending}
      />
      {file ? (
        <FileVersionsSheet
          visible={versionsOpen}
          onClose={() => setVersionsOpen(false)}
          fileId={file.id}
          currentVersion={file.version}
        />
      ) : null}
    </Screen>
  );
}

function LoadingFile() {
  const T = useTheme();
  const height = usePreviewHeight(PHOTO_RATIO);
  return (
    <>
      <View style={{ height, backgroundColor: T.surface }} />
      <LoadingState rows={4} leading="none" />
    </>
  );
}

/** The name below the preview. The header repeats it once this one is out of sight. */
function FileName({ name }: { name: string }) {
  const { setTitleEnd } = useScreenState();
  return (
    <View
      style={styles.inset}
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        setTitleEnd(y + height);
      }}
    >
      <AppText variant="title2" accessibilityRole="header" selectable>
        {name}
      </AppText>
    </View>
  );
}

function FactRows({ facts }: { facts: FileFact[] }) {
  return (
    <>
      {facts.map(({ label, value }) => (
        <ListRow key={label} title={label} value={value} />
      ))}
    </>
  );
}

function CameraFacts({ exif }: { exif: Record<string, string> }) {
  const facts = Object.entries(exif)
    .slice(0, CAMERA_FACTS_SHOWN)
    .map(([label, value]) => ({ label, value }));
  if (facts.length === 0) return null;
  return (
    <ListGroup title="Camera">
      <FactRows facts={facts} />
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  // The preview touches the header.
  page: { paddingTop: 0 },
  inset: { paddingHorizontal: GUTTER },
  // Right under the name, inside the gap of the page.
  facts: { paddingHorizontal: GUTTER, marginTop: SPACE.xs - GAP },
});
