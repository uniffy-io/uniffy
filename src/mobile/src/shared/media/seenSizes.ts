import { onAuthBoundary } from "@core/auth/sessionEvents";
import type { Size } from "@shared/media/shapes";

const MOST = 500;
const sizes = new Map<string, Size>();
onAuthBoundary(() => sizes.clear());

/**
 * Sizes of pictures seen before, so the next place that shows one has its shape at once. Android
 * reports what it holds in memory, so the shape is right and the pixels can be fewer.
 */
export const seenSizes = {
  get: (key: string): Size | undefined => sizes.get(key),
  add: (key: string, size: Size): void => {
    sizes.set(key, size);
    if (sizes.size > MOST) sizes.delete(sizes.keys().next().value as string);
  },
};
