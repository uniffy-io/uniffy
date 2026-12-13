import type { AppDispatch } from "@/app/store";
import { uploadService } from "@/features/files/upload/uploadService";
import { projectUploadedFile } from "@/features/files/store/fileListThunks";
import type { UploadInput, UploadHandle } from "@/features/files/upload/uploadTypes";

/** Enqueue files/editor uploads and project each completed File row into the files store. */
export function enqueueFileUploads(inputs: UploadInput[], dispatch: AppDispatch): UploadHandle[] {
  const handles = uploadService.enqueue(inputs);
  for (const handle of handles) {
    handle.done
      .then(({ file }) => {
        dispatch(projectUploadedFile(file));
      })
      .catch(() => {
        // A failure shows in the tray and toasts centrally; there is nothing to project.
      });
  }
  return handles;
}
