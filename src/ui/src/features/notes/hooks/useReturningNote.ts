import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useAppDispatch } from "@/app/hooks";
import { prefetchNote } from "@/features/notes/store/notesThunks";
import { useContentAccessRefetch } from "@/features/notifications/hooks/useContentAccessRefetch";

/** Reads the lost note on screen again when its access may be back. The store dropped it with the
 * access, so a refresh of stored notes passes it by. */
export function useReturningNote(lostNoteId: string | undefined): void {
  const dispatch = useAppDispatch();
  useContentAccessRefetch(ContentType.NOTE, (changes) => {
    const mayReturn = changes.some(
      ({ action, contentId }) => action !== "revoked" && (!contentId || contentId === lostNoteId),
    );
    if (lostNoteId && mayReturn) void dispatch(prefetchNote(lostNoteId));
  });
}
