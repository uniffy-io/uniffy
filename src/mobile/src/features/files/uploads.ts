import { Alert } from "react-native";
import { queryClient } from "@core/api/queryClient";
import { onAuthBoundary } from "@core/auth/sessionEvents";
import { deletePickedFile } from "@core/storage/temporaryFiles";
import { uploadAsset } from "@shared/files/uploadAsset";
import type { UploadFileArgs } from "@shared/files/uploadAsset";
import { userFacingError } from "@shared/lib/userFacingError";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

/** Percent of every file of a run, by its place on the phone. */
type Progress = ReadonlyMap<string, number>;

const NONE: Progress = new Map();
const running = createValueStore(NONE);
let session = new AbortController();

onAuthBoundary(() => {
  session.abort();
  session = new AbortController();
  running.set(NONE);
});

function report(files: readonly UploadFileArgs[], percent: number): void {
  const next = new Map(running.get());
  for (const file of files) next.set(file.uri, percent);
  running.set(next);
}

function forget(files: readonly UploadFileArgs[]): void {
  const next = new Map(running.get());
  for (const file of files) next.delete(file.uri);
  running.set(next);
}

/**
 * Uploads files one after another. The run belongs to no screen, so it goes on and stays visible
 * when the person leaves the folder it started in.
 */
export function uploadFiles(organizationId: string, files: readonly UploadFileArgs[]): void {
  void run(organizationId, files, session.signal);
}

async function run(
  organizationId: string,
  files: readonly UploadFileArgs[],
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    discard(files);
    return;
  }
  report(files, 0);
  const onProgress = (file: UploadFileArgs) => (percent: number) => {
    if (!signal.aborted) report([file], percent);
  };
  for (const [index, file] of files.entries()) {
    try {
      await uploadAsset(organizationId, file, onProgress(file), signal);
    } catch (error) {
      const left = files.slice(index);
      if (signal.aborted) {
        discard(left);
        return;
      }
      forget(files);
      askAgain(error, left, () => void run(organizationId, left, signal));
      return;
    }
    deletePickedFile(file.uri);
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void queryClient.invalidateQueries({ queryKey: ["files-tree"] });
  }
  forget(files);
}

function discard(files: readonly UploadFileArgs[]): void {
  for (const file of files) deletePickedFile(file.uri);
}

/** The copies stay until the answer, since a new photo exists nowhere else. */
function askAgain(error: unknown, files: readonly UploadFileArgs[], retry: () => void): void {
  const fallback =
    files.length === 1
      ? `"${files[0].filename}" was not uploaded.`
      : `${files.length} files were not uploaded.`;
  Alert.alert("Could not upload", userFacingError(error, fallback), [
    { text: "Cancel", style: "cancel", onPress: () => discard(files) },
    { text: "Try again", onPress: retry },
  ]);
}

/** How many files the running uploads hold, and how far all of them are together. */
export function useUploads(): { count: number; percent: number } {
  const percents = [...useStoreValue(running).values()];
  const sum = percents.reduce((total, percent) => total + percent, 0);
  return { count: percents.length, percent: Math.round(sum / Math.max(1, percents.length)) };
}
