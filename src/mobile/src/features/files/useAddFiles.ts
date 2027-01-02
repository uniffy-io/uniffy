import { useCallback } from "react";
import { useAuth } from "@core/providers/AuthContext";
import { pickDocuments, takePhoto, type PickedFile } from "@shared/files/pickFiles";
import { uploadFiles } from "@features/files/uploads";

/** Puts files of the phone or a new photo into a folder. */
export function useAddFiles(folderId: string | null) {
  const { organizationId } = useAuth();

  const add = useCallback(
    (files: readonly PickedFile[]) => {
      if (files.length === 0 || !organizationId) return;
      uploadFiles(
        organizationId,
        files.map(({ uri, name, mimeType, size }) => ({
          uri,
          filename: name,
          mimeType,
          size,
          folderId: folderId ?? undefined,
        })),
      );
    },
    [folderId, organizationId],
  );

  return {
    pickFiles: useCallback(async () => add(await pickDocuments()), [add]),
    takePhoto: useCallback(async () => add(await takePhoto()), [add]),
  };
}
