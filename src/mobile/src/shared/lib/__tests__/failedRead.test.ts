import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query";
import { readState } from "@shared/lib/failedRead";

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.mount();
});
afterEach(() => {
  onlineManager.setOnline(true);
  client.clear();
  client.unmount();
});

function open(queryFn: () => Promise<unknown>, enabled = true) {
  const observer = new QueryObserver(client, { queryKey: ["item"], queryFn, enabled });
  const stop = observer.subscribe(() => {});
  return { state: () => readState(observer.getCurrentResult()), stop };
}

describe("readState", () => {
  it("counts a read that waits for the network as loading and goes on by itself", async () => {
    onlineManager.setOnline(false);
    const page = open(async () => "text");
    expect(page.state()).toBe("loading");
    onlineManager.setOnline(true);
    await vi.waitFor(() => expect(page.state()).toBe("ready"));
    page.stop();
  });

  it("tells a failure, an empty answer and a read without an id apart from loading", async () => {
    const failing = open(() => Promise.reject(new Error("down")));
    await vi.waitFor(() => expect(failing.state()).toBe("error"));
    failing.stop();
    client.clear();
    const gone = open(async () => null);
    await vi.waitFor(() => expect(gone.state()).toBe("error"));
    gone.stop();
    client.clear();
    expect(open(async () => "text", false).state()).toBe("error");
  });
});
