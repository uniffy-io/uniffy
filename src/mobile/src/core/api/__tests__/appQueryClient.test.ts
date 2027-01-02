import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryObserver, type QueryKey } from "@tanstack/react-query";
import { AppQueryClient } from "@core/api/appQueryClient";

const KEY = ["list", "a"];
const LAG_MS = 300;

let client: AppQueryClient;
let server: string;
const closers: (() => void)[] = [];

/** A screen that reads from a server whose answer is as old as the request. */
function open(queryKey: QueryKey = KEY) {
  const read = vi.fn(async () => {
    const answer = server;
    await new Promise((resolve) => setTimeout(resolve, LAG_MS));
    if (answer === "down") throw new Error(answer);
    return answer;
  });
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  closers.push(observer.subscribe(() => {}));
  return { read, data: () => client.getQueryData(queryKey) };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  client = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
  server = "old";
});

afterEach(() => {
  for (const close of closers.splice(0)) close();
  client.clear();
  vi.useRealTimers();
});

describe("a change during a first read", () => {
  it("is asked for after the answer, once for all changes", async () => {
    const screen = open();
    await pass(LAG_MS / 2);
    server = "new";
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: ["list"] });
    await pass(LAG_MS / 2);
    expect(screen.data()).toBe("old");
    await pass(LAG_MS);
    expect(screen.data()).toBe("new");
    await pass(LAG_MS * 4);
    expect(screen.read).toHaveBeenCalledTimes(2);
  });

  it("does not call the read off for rows the app wrote itself", async () => {
    const screen = open();
    await pass(LAG_MS / 2);
    client.setQueryData(KEY, "own", { updatedAt: 0 });
    void client.invalidateQueries({ queryKey: KEY });
    await pass(LAG_MS / 2);
    expect(screen.data()).toBe("old");
  });

  it("lets a caller wait for the answer that holds the change", async () => {
    const screen = open();
    await pass(LAG_MS / 2);
    server = "new";
    const settled = vi.fn();
    void client.invalidateQueries({ queryKey: KEY }).then(() => settled(screen.data()));
    await pass(LAG_MS / 2);
    expect(settled).not.toHaveBeenCalled();
    await pass(LAG_MS);
    expect(settled).toHaveBeenCalledWith("new");
  });

  it("leaves a failed read alone", async () => {
    server = "down";
    const screen = open();
    await pass(LAG_MS / 2);
    void client.invalidateQueries({ queryKey: KEY });
    await pass(LAG_MS * 4);
    expect(screen.read).toHaveBeenCalledTimes(1);
  });
});

describe("other invalidations", () => {
  it("replace a running read of a list that is shown, next to one that loads", async () => {
    const shown = open();
    await pass(LAG_MS);
    void client.invalidateQueries({ queryKey: KEY });
    await pass(LAG_MS / 2);
    const loading = open(["list", "b"]);
    await pass(LAG_MS / 4);
    server = "new";
    void client.invalidateQueries({ queryKey: ["list"] });
    await pass(LAG_MS);
    expect(shown.data()).toBe("new");
    expect(shown.read).toHaveBeenCalledTimes(3);
    await pass(LAG_MS);
    expect(loading.data()).toBe("new");
    expect(loading.read).toHaveBeenCalledTimes(2);
  });

  it("only mark what should not be read at once", async () => {
    const screen = open();
    await pass(LAG_MS);
    await client.invalidateQueries({ queryKey: KEY, refetchType: "none" });
    await pass(LAG_MS);
    expect(screen.read).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
  });
});
