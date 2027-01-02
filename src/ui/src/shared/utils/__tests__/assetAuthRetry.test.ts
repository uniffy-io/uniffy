import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAssetAuthErrorHandler } from "@/shared/utils/assetAuthRetry";

const refresh = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/config/api", () => ({ refreshAccessToken: refresh }));

const SRC = "/api/files/org/file";

class FakeImage {
  isConnected = true;
  src = SRC;
  closest = () => null;
  getAttribute = () => this.src;
  setAttribute = (_name: string, value: string) => {
    this.src = value;
  };
}

let page: EventTarget;
let network: { onLine: boolean };

function fail(image: FakeImage) {
  const event = new Event("error");
  Object.defineProperty(event, "target", { value: image });
  page.dispatchEvent(event);
}

beforeEach(() => {
  refresh.mockClear();
  page = Object.assign(new EventTarget(), { location: { origin: "https://uniffy.test" } });
  network = { onLine: true };
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", network);
  vi.stubGlobal("HTMLImageElement", FakeImage);
  vi.stubGlobal("HTMLMediaElement", class {});
  installAssetAuthErrorHandler();
});

afterEach(() => vi.unstubAllGlobals());

it("retries a failed asset once after a refresh", async () => {
  const image = new FakeImage();
  fail(image);
  await vi.waitFor(() => expect(image.src).toContain("_r="));
  fail(image);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps the only retry of an asset that fails offline until the network is back", async () => {
  const image = new FakeImage();
  network.onLine = false;
  fail(image);
  await Promise.resolve();
  expect(refresh).not.toHaveBeenCalled();
  expect(image.src).toBe(SRC);

  network.onLine = true;
  page.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(image.src).toContain("_r="));
  expect(refresh).toHaveBeenCalledOnce();
});

it("leaves an asset alone that left the page while offline", () => {
  const image = new FakeImage();
  network.onLine = false;
  fail(image);
  image.isConnected = false;
  network.onLine = true;
  page.dispatchEvent(new Event("online"));
  expect(refresh).not.toHaveBeenCalled();
});
