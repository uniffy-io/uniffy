import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { deletePickedFile } from "@core/storage/temporaryFiles";
import { uploadAsset } from "@shared/files/uploadAsset";
import { filesApi } from "@shared/files/filesApi";
import { pickDocuments, pickPhotos, type PickedFile } from "@shared/files/pickFiles";

export type PendingAttachment = {
  localId: string;
  filename: string;
  mimeType: string;
  uri: string;
  fileId: string | null;
  progress: number;
  error: boolean;
};

const tellNotOpened = alertFailure("Could not attach", "The files could not be opened.");

// Composer attachment pipeline: pick, upload into the shared attachments
// folder, track per-item progress. The ready file ids ride on SendMessage.
export function useComposerAttachments() {
  const { organizationId } = useAuth();
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const controllersRef = useRef(new Map<string, AbortController>());
  // The thumbnail shows the picked copy, so it stays until the attachment is sent or given up.
  const pickedRef = useRef(new Map<string, string>());

  const discard = useCallback((localId: string) => {
    controllersRef.current.get(localId)?.abort();
    controllersRef.current.delete(localId);
    const uri = pickedRef.current.get(localId);
    if (uri) deletePickedFile(uri);
    pickedRef.current.delete(localId);
  }, []);

  useEffect(() => {
    const picked = pickedRef.current;
    return () => {
      for (const localId of picked.keys()) discard(localId);
    };
  }, [discard]);

  const uploadPicked = useCallback(
    (assets: readonly PickedFile[]) => {
      if (!organizationId) return;
      for (const asset of assets) {
        const localId = `att-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        const controller = new AbortController();
        controllersRef.current.set(localId, controller);
        pickedRef.current.set(localId, asset.uri);
        setPending((prev) => [
          ...prev,
          {
            localId,
            filename: asset.name,
            mimeType: asset.mimeType,
            uri: asset.uri,
            fileId: null,
            progress: 0,
            error: false,
          },
        ]);
        void (async () => {
          try {
            const folderRes = await filesApi.getAttachmentsFolder({ organizationId });
            const res = await uploadAsset(
              organizationId,
              {
                uri: asset.uri,
                filename: asset.name,
                mimeType: asset.mimeType,
                size: 0,
                folderId: folderRes.folderId,
              },
              (pct) =>
                setPending((prev) =>
                  prev.map((p) => (p.localId === localId ? { ...p, progress: pct } : p)),
                ),
              controller.signal,
            );
            const fileId = res.file?.id ?? null;
            setPending((prev) =>
              prev.map((p) =>
                p.localId === localId ? { ...p, fileId, progress: 100, error: !fileId } : p,
              ),
            );
          } catch {
            // A removed row was cancelled on purpose; the map below is a no-op.
            setPending((prev) =>
              prev.map((p) => (p.localId === localId ? { ...p, error: true } : p)),
            );
          } finally {
            controllersRef.current.delete(localId);
          }
        })();
      }
    },
    [organizationId],
  );

  const handleAttach = useCallback(() => {
    Alert.alert("Add attachment", undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Photo or video",
        onPress: () => void pickPhotos().then(uploadPicked).catch(tellNotOpened),
      },
      {
        text: "Document",
        onPress: () => void pickDocuments().then(uploadPicked).catch(tellNotOpened),
      },
    ]);
  }, [uploadPicked]);

  const remove = useCallback(
    (localId: string) => {
      discard(localId);
      setPending((prev) => prev.filter((p) => p.localId !== localId));
    },
    [discard],
  );

  /** Empties the row. The files go with it, so a message that may come back gives them back. */
  const take = useCallback(() => {
    setPending([]);
    return {
      giveBack: () => setPending((since) => [...pending, ...since]),
      discard: () => pending.forEach(({ localId }) => discard(localId)),
    };
  }, [pending, discard]);

  const uploading = pending.some((p) => !p.fileId && !p.error);
  const readyFileIds = pending.filter((p) => p.fileId).map((p) => p.fileId as string);

  return { pending, handleAttach, remove, take, uploading, readyFileIds };
}
