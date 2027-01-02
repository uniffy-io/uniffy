import { placeForBlock, placeForWords, putBlock, putReference } from "@shared/editor/insertBlock";
import { mediaKind, mediaMarkup } from "@shared/editor/fileMarkup";
import { splice, type ShownEdit, type ShownText } from "@shared/mentions/shownText";
import { addUploadSign, uploadSign } from "@shared/mentions/uploadSigns";

/** What takes the place of a sign once the file is on the server. */
export type UploadEntry = { block: string } | { label: string; urn: string };

type UploadedFile = { organizationId: string; fileId: string; name: string; mimeType: string };

/** A picture, a video or a sound is shown in the text. Any other file is mentioned. */
export function entryFor({ organizationId, fileId, name, mimeType }: UploadedFile): UploadEntry {
  const kind = mediaKind(mimeType);
  return kind
    ? { block: mediaMarkup(kind, organizationId, fileId, name) }
    : { label: name, urn: `urn:uniffy:content:FILE:${fileId}` };
}

/** Keeps a place at the cursor for each file, in their order, and the cursor behind them. */
export function signUploads(
  shown: ShownText,
  caret: number,
  files: readonly { id: string; mimeType: string }[],
): ShownEdit {
  let next = shown;
  let at = caret;
  for (const { id, mimeType } of files) {
    const place = mediaKind(mimeType) ? placeForBlock(next, at) : placeForWords(next, at);
    next = addUploadSign(next, place, id);
    if (place <= at) at += 1;
  }
  const last = files.length > 0 ? uploadSign(next, files[files.length - 1].id) : undefined;
  const behind = last?.end ?? caret;
  return { shown: next, selection: { start: behind, end: behind } };
}

/** Puts the entries in place of their signs, and takes out the signs of uploads that are `unknown`. */
export function placeUploads(
  { shown, selection }: ShownEdit,
  entries: ReadonlyMap<string, UploadEntry>,
  unknown: (upload: string) => boolean,
): ShownEdit {
  let edit: ShownEdit = { shown, selection };
  for (const { upload } of shown.pieces) {
    const sign = upload === undefined ? undefined : uploadSign(edit.shown, upload);
    if (!sign?.upload) continue;
    const entry = entries.get(sign.upload);
    if (entry) {
      edit =
        "block" in entry
          ? putBlock(edit.shown, sign, entry.block, edit.selection)
          : putReference(edit.shown, sign, entry, edit.selection);
    } else if (unknown(sign.upload)) {
      const moved = (index: number) => (index >= sign.end ? index - 1 : index);
      edit = {
        shown: splice(edit.shown, sign.start, sign.end, ""),
        selection: { start: moved(edit.selection.start), end: moved(edit.selection.end) },
      };
    }
  }
  return edit;
}
