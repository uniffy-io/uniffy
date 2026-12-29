/** Resolves a user's avatar URL against the org member directory, which is the authority on
 *  who has one. A user the directory does not cover gets `null` (initials) rather than a URL
 *  that is guaranteed to 404. Callers keep `onError` as a race guard for deleted avatars.
 *
 *  The directory entry's URL is rebuilt at the caller's variant rather than used verbatim:
 *  the server picks one size for every consumer, so a 40px avatar would otherwise load the
 *  same bytes as a 16px one. The upload's content hash is carried over so the browser still
 *  drops the old image the moment someone changes their avatar. */

import { useMemo } from "react";
import { useAppSelector } from "@/app/hooks";
import { useDirectoryMember } from "@/features/admin/hooks/useDirectory";
import { avatarVersionFromUrl, buildAvatarUrl, type AvatarVariant } from "@/shared/utils/fileUrls";

export function useAvatarUrl(userId: string, size: AvatarVariant = "sm"): string | null {
  const currentUser = useAppSelector((state) => state.auth.user);
  const member = useDirectoryMember(userId);

  return useMemo(() => {
    if (!userId) return null;

    if (currentUser && currentUser.id === userId) {
      return currentUser.hasAvatar
        ? buildAvatarUrl(userId, size, avatarVersionFromUrl(currentUser.avatarUrl))
        : null;
    }

    if (!member?.hasAvatar) return null;

    return buildAvatarUrl(userId, size, avatarVersionFromUrl(member.avatarUrl));
  }, [userId, size, member, currentUser]);
}
