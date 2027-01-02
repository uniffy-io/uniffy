import {
  aroundPieces,
  splice,
  toShownIndex,
  toSourceIndex,
  type Piece,
  type ShownText,
} from "@shared/mentions/shownText";

/** One letter that every system font has, since Android draws a field in a single font while typing. */
export const UPLOAD_SIGN = "\u25A3";

/**
 * Keeps the place of a file in the text until it is on the server. The sign has no source, so it is
 * never stored and nobody else sees it.
 */
export function addUploadSign(shown: ShownText, at: number, upload: string): ShownText {
  const sign: Piece = { start: 0, end: UPLOAD_SIGN.length, raw: "", kind: "upload", upload };
  return splice(shown, at, at, { text: UPLOAD_SIGN, pieces: [sign] });
}

export function uploadSign({ pieces }: ShownText, upload: string): Piece | undefined {
  return pieces.find((piece) => piece.upload === upload);
}

/**
 * Brings the signs and the cursor of a field over to a text that others changed. `mapIndex` tells
 * where a place of the old source is in the new one.
 */
export function carryPlaces(
  from: ShownText,
  to: ShownText,
  mapIndex: (index: number) => number,
  caret: number,
): { shown: ShownText; caret: number } {
  const placeIn = (shown: ShownText, index: number) => {
    const place = toShownIndex(shown, mapIndex(toSourceIndex(from, index)));
    return aroundPieces(shown, { start: place, end: place }).start;
  };
  // From the last one on, so signs that share a place keep their order.
  const shown = from.pieces
    .filter((piece) => piece.kind === "upload")
    .reduceRight(
      (next, sign) => addUploadSign(next, placeIn(next, sign.start), sign.upload ?? ""),
      to,
    );
  const before = from.pieces.find((piece) => piece.kind === "upload" && piece.end === caret);
  const sign = before?.upload ? uploadSign(shown, before.upload) : undefined;
  return { shown, caret: sign?.end ?? placeIn(shown, caret) };
}
