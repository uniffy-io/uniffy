import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { confirmOrgMove } from "@features/notes/orgMoveConfirm";
import type { NotePlacement } from "@features/notes/noteTree";
import { useMoveNote } from "@features/notes/useNoteMutations";
import { alertFailure } from "@shared/lib/alertFailure";
import { confirmOwnerOnly } from "@shared/permissions/confirmOwnerOnly";
import { permissionsApi } from "@shared/permissions/permissionsApi";
import { AccessMode, ContentType } from "@uniffy/proto/common/v1/common_pb";

type NoteMove = {
  from: NotePlacement;
  /** Left out while the same people keep their access. */
  targetAccessMode?: AccessMode;
  /** Empty string detaches the note from its folder. */
  parentId?: string;
};

/** Moves a note, and asks first when the move gives access to everybody or takes it from people. */
export function useNoteMove(): {
  move: (args: NoteMove, onStart?: () => void) => void;
  moving: boolean;
} {
  const { organizationId } = useAuth();
  const moveNote = useMoveNote();
  const hasMembers = useMutation({
    mutationFn: async (contentId: string) => {
      const { members } = await permissionsApi.listMembers({
        organizationId: organizationId!,
        contentType: ContentType.NOTE,
        contentId,
      });
      return members.length > 0;
    },
    onError: alertFailure("Could not move", "The note is still where it was."),
  });

  const move = (args: NoteMove, onStart?: () => void) => {
    const run = (removeMembers = false) => {
      onStart?.();
      moveNote.mutate({ ...args, removeMembers });
    };
    if (args.targetAccessMode === AccessMode.OPEN_TO_ORG) {
      confirmOrgMove(() => run());
    } else if (args.targetAccessMode === AccessMode.OWNER_ONLY) {
      hasMembers.mutate(args.from.id, {
        onSuccess: (shared) => (shared ? confirmOwnerOnly(() => run(true)) : run()),
      });
    } else {
      run();
    }
  };

  return { move, moving: moveNote.isPending || hasMembers.isPending };
}
