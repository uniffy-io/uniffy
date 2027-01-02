import { useState } from "react";
import type { ImageLoadEventData } from "expo-image";
import { assetAuthStale } from "@core/auth/assetAuth";
import { refreshSession } from "@core/auth/refresh";
import { pictureRequest } from "@shared/media/mediaRequest";
import type { MediaSource } from "@shared/media/mediaSource";
import { seenSizes } from "@shared/media/seenSizes";
import type { Size } from "@shared/media/shapes";

const SECOND_TRY_MS = 2000;

/** A picture of this server gets a second try by itself. `image` are the props of its `Image`. */
export function usePicture(source: MediaSource, version?: number) {
  const own = "file" in source;
  const [attempt, setAttempt] = useState(0);
  const { uri, headers } = pictureRequest(source, version);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ uri: string; size: Size } | null>(null);

  const retry = async () => {
    if (own && assetAuthStale()) await refreshSession().catch(() => null);
    setFailedUri(null);
    setAttempt((count) => count + 1);
  };

  return {
    uri,
    headers,
    failed: failedUri === uri,
    loaded: loaded?.uri === uri,
    size: loaded?.uri === uri ? loaded.size : seenSizes.get(uri),
    retry,
    imageKey: `${uri}#${attempt}`,
    image: {
      source: { uri, headers },
      // The default writes the file to the disk.
      cachePolicy: "memory" as const,
      onLoad: ({ source: { width, height } }: ImageLoadEventData) => {
        if (!width || !height) return;
        seenSizes.add(uri, { width, height });
        setLoaded({ uri, size: { width, height } });
      },
      onError: () => {
        if (!own || attempt > 0) setFailedUri(uri);
        // A login that ran out while the app was away, or a server that starts again.
        else if (assetAuthStale()) void retry();
        else setTimeout(() => void retry(), SECOND_TRY_MS);
      },
    },
  };
}
