import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchWaveformBytes,
  WAVEFORM_SIZE_LIMIT,
} from "@/components/editor/plugins/audio/waveformSource";

function answer(size: number | null, status = 200) {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start: (controller) => controller.enqueue(new Uint8Array([1, 2, 3])),
    cancel,
  });
  const headers = new Headers(size === null ? {} : { "Content-Length": String(size) });
  const response = new Response(body, { status, headers });
  const read = vi.spyOn(response, "arrayBuffer").mockResolvedValue(new ArrayBuffer(3));
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  return { cancel, read, fetch };
}

const load = (src = "/api/media/org/file") => fetchWaveformBytes(src, new AbortController().signal);

afterEach(() => vi.unstubAllGlobals());

describe("fetchWaveformBytes", () => {
  it.each([
    ["over the limit", WAVEFORM_SIZE_LIMIT + 1, 200],
    ["of unknown size", null, 200],
    ["that is missing", 30, 404],
  ])("stops the download of a sound %s", async (_case, size, status) => {
    const { cancel, read, fetch } = answer(size, status);

    expect(await load()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads a sound up to the limit with one plain GET", async () => {
    const { cancel, fetch } = answer(WAVEFORM_SIZE_LIMIT);

    expect((await load())?.byteLength).toBe(3);
    expect(cancel).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe("/api/media/org/file?full=true");
    expect(fetch.mock.calls[0][1]?.method ?? "GET").toBe("GET");
  });

  it("keeps the query of a versioned source", async () => {
    const { fetch } = answer(3);

    await load("/api/media/org/file?v=2");
    expect(fetch.mock.calls[0][0]).toBe("/api/media/org/file?v=2&full=true");
  });
});
