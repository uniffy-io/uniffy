import { useState } from "react";
import { seenSizes } from "@shared/media/seenSizes";
import { VIDEO_RATIO, ratioOf, type Size } from "@shared/media/shapes";

/** Shape of a video. The server does not know it, but the first picture has it. */
export function useVideoRatio(fileId: string | undefined, measured: Size | undefined) {
  const key = fileId ? `video:${fileId}` : "";
  const [size, setSize] = useState(() => seenSizes.get(key));
  return {
    ratio: ratioOf(measured?.width ? measured : size, VIDEO_RATIO),
    onSize: (seen: Size) => {
      seenSizes.add(key, seen);
      setSize(seen);
    },
  };
}
