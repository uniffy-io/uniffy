import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { useAuth } from "@core/providers/AuthContext";
import { notesApi } from "@features/notes/notesApi";
import { noteToPlain } from "@features/notes/noteSerializer";
import type { ContentBucket } from "@features/notes/noteSerializer";
import { useNote } from "@features/notes/useNotes";
import {
  flattenTreePages,
  mergeNoteStreams,
  NOTE_LIST_ORDER_FOR,
  NOTE_PAGE_SIZE,
  NOTE_SECTION_FOR_BUCKET,
  noteToTreeNode,
  noteTreeKeys,
} from "@features/notes/noteTree";
import type { NoteStream, NoteTreePage, TreeOrder } from "@features/notes/noteTree";
import { NodeType, NoteListOrder } from "@uniffy/proto/notes/v1/notes_pb";
import type { ListNotesRequestSchema } from "@uniffy/proto/notes/v1/notes_pb";

async function fetchNoteTreePage(
  request: MessageInitShape<typeof ListNotesRequestSchema>,
): Promise<NoteTreePage> {
  const response = await notesApi.listNotes(request);
  return {
    nodes: response.notes.map((note) => noteToTreeNode(noteToPlain(note))),
    nextCursor: response.nextCursor ?? null,
    counts: request.includeCounts
      ? {
          total: response.totalCount,
          folders: response.folderCount,
          capped: response.countsCapped,
        }
      : undefined,
  };
}

const nextPageParam = (last: NoteTreePage) => last.nextCursor ?? undefined;

/** Roots of one sidebar section: notes whose parent is not a live note of that section. */
export function useNoteSectionRoots(section: ContentBucket, order: TreeOrder, enabled = true) {
  const { organizationId, user } = useAuth();
  const userId = user?.id;

  return useInfiniteQuery({
    queryKey: noteTreeKeys.rootsInOrder(organizationId, userId, section, order),
    enabled: enabled && !!organizationId && !!userId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchNoteTreePage({
        organizationId: organizationId!,
        section: NOTE_SECTION_FOR_BUCKET[section],
        parentId: "",
        order: NOTE_LIST_ORDER_FOR[order],
        limit: NOTE_PAGE_SIZE,
        cursor: pageParam,
      }),
    getNextPageParam: nextPageParam,
  });
}

type SectionRootsQuery = ReturnType<typeof useNoteSectionRoots>;

function useSectionStream(query: SectionRootsQuery): NoteStream {
  const { data, isPending, hasNextPage } = query;
  return useMemo(
    () => ({
      items: flattenTreePages(data?.pages),
      // A section still loading holds the merge back; a failed one drops out of it.
      hasMore: data ? hasNextPage : isPending,
    }),
    [data, isPending, hasNextPage],
  );
}

/** Roots of the shown sections as one list in `order`; each section pages on its own. */
export function useMergedSectionRoots(shown: ContentBucket[], order: TreeOrder) {
  const showsPersonal = shown.includes("personal");
  const showsShared = shown.includes("shared");
  const showsOrganization = shown.includes("organization");
  const personal = useNoteSectionRoots("personal", order, showsPersonal);
  const shared = useNoteSectionRoots("shared", order, showsShared);
  const organization = useNoteSectionRoots("organization", order, showsOrganization);
  const personalStream = useSectionStream(personal);
  const sharedStream = useSectionStream(shared);
  const organizationStream = useSectionStream(organization);

  const merged = useMemo(() => {
    const streams: NoteStream[] = [];
    if (showsPersonal) streams.push(personalStream);
    if (showsShared) streams.push(sharedStream);
    if (showsOrganization) streams.push(organizationStream);
    return mergeNoteStreams(streams, order);
  }, [
    order,
    showsPersonal,
    showsShared,
    showsOrganization,
    personalStream,
    sharedStream,
    organizationStream,
  ]);

  // Same order as the streams above, so a limiting index names its query.
  const queries: SectionRootsQuery[] = [];
  if (showsPersonal) queries.push(personal);
  if (showsShared) queries.push(shared);
  if (showsOrganization) queries.push(organization);
  return {
    items: merged.items,
    isLoading: queries.some((q) => q.isPending) && merged.items.length === 0,
    /** Nothing to show, and at least one section did not answer. */
    isError: queries.some((q) => q.isLoadingError) && merged.items.length === 0,
    isFetchingMore: queries.some((q) => q.isFetchingNextPage),
    isRefreshing: queries.some((q) => q.isFetching && !q.isPending && !q.isFetchingNextPage),
    loadMore: () => {
      for (const index of merged.limiting) {
        const query = queries[index];
        if (query?.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
      }
    },
    refresh: () => {
      for (const query of queries) void query.refetch();
    },
  };
}

/** Every live child of a note the viewer can see, whatever section each sits in. */
export function useNoteFolderChildren(folderId: string | undefined, order: TreeOrder) {
  const { organizationId, user } = useAuth();
  const userId = user?.id;

  return useInfiniteQuery({
    queryKey: noteTreeKeys.childrenInOrder(organizationId, userId, folderId ?? "", order),
    enabled: !!organizationId && !!userId && !!folderId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchNoteTreePage({
        organizationId: organizationId!,
        parentId: folderId!,
        order: NOTE_LIST_ORDER_FOR[order],
        limit: NOTE_PAGE_SIZE,
        cursor: pageParam,
        includeCounts: pageParam === undefined,
      }),
    getNextPageParam: nextPageParam,
  });
}

/** Folders directly under `parentId` (section roots when null), for the move picker. */
export function useFolderPickerBranch(
  section: ContentBucket,
  parentId: string | null,
  enabled = true,
) {
  const { organizationId, user } = useAuth();
  const userId = user?.id;

  return useInfiniteQuery({
    queryKey: noteTreeKeys.folderBranch(organizationId, userId, section, parentId),
    enabled: enabled && !!organizationId && !!userId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      fetchNoteTreePage({
        organizationId: organizationId!,
        section: NOTE_SECTION_FOR_BUCKET[section],
        parentId: parentId ?? "",
        nodeTypes: [NodeType.FOLDER],
        order: NoteListOrder.TREE,
        limit: NOTE_PAGE_SIZE,
        cursor: pageParam,
      }),
    getNextPageParam: nextPageParam,
  });
}

export type Breadcrumb = { id: string; title: string; isFolder: boolean };

/** Visible live ancestors of a note, root first, without the note itself. */
export function useNoteBreadcrumb(noteId: string | undefined): Breadcrumb[] {
  const { data } = useNote(noteId);

  return useMemo(
    () =>
      (data?.ancestors ?? []).map((ancestor) => ({
        id: ancestor.id,
        title: ancestor.title || "Untitled",
        isFolder: ancestor.nodeType === NodeType.FOLDER,
      })),
    [data?.ancestors],
  );
}

export function breadcrumbHref(crumb: Breadcrumb): string {
  return crumb.isFolder ? `/notes/folder/${crumb.id}` : `/notes/${crumb.id}`;
}
