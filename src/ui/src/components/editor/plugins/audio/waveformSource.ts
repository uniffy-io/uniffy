/** Larger sounds keep the placeholder waveform. */
export const WAVEFORM_SIZE_LIMIT = 50 * 1024 * 1024;

/** Null when the sound cannot be read, is over the limit or does not tell its size. */
export async function fetchWaveformBytes(
  src: string,
  signal: AbortSignal,
): Promise<ArrayBuffer | null> {
  const res = await fetch(src.includes("?") ? `${src}&full=true` : `${src}?full=true`, { signal });
  const size = Number(res.headers.get("content-length"));
  if (!res.ok || !size || size > WAVEFORM_SIZE_LIMIT) {
    // The download goes on in the background until the body is cancelled.
    await res.body?.cancel();
    return null;
  }
  return res.arrayBuffer();
}
