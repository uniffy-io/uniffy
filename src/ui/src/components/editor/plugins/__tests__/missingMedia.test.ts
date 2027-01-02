import {
  Children,
  createElement,
  isValidElement,
  type FunctionComponent,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioBlock } from "@/components/editor/plugins/audio/AudioBlock";
import { ResizableImage } from "@/components/editor/plugins/image/ResizableImage";
import { MediaNotice } from "@/components/editor/plugins/MediaNotice";
import { VideoBlock } from "@/components/editor/plugins/video/VideoBlock";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  deps: new Map<number, readonly unknown[]>(),
  effects: [] as (() => void)[],
  cleanups: new Map<number, () => void>(),
  playback: { kind: "original" },
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] = value;
      },
    ];
  },
  useRef: (current: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current };
    return hooks.values[index];
  },
  useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.deps.get(index);
    if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) {
      hooks.effects.push(() => {
        hooks.cleanups.get(index)?.();
        hooks.cleanups.delete(index);
        const cleanup = effect();
        if (cleanup) hooks.cleanups.set(index, cleanup);
      });
    }
    hooks.deps.set(index, deps);
  },
  useCallback: (callback: unknown) => callback,
}));
vi.mock("video.js", () => ({ default: vi.fn() }));
vi.mock("@/features/files/hooks/usePlaybackSource", () => ({
  usePlaybackSource: (src: string) => ({ ...hooks.playback, src, downloadUrl: src }),
}));
vi.mock("@/components/editor/plugins/audio/waveformSource", () => ({
  fetchWaveformBytes: () => Promise.resolve(null),
}));

type Element = ReactElement<Record<string, unknown>>;

function elements(node: ReactNode): Element[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Record<string, unknown>>(child)) return [];
    return [child, ...elements(child.props.children as ReactNode)];
  });
}

const sound = Object.assign(new EventTarget(), {
  HAVE_NOTHING: 0,
  readyState: 0,
  duration: 3,
  src: "",
  pause: vi.fn(),
  load: vi.fn(),
  removeAttribute: vi.fn(),
});

function render<Props>(component: FunctionComponent<Props>, props: Props): Element[] {
  hooks.cursor = 0;
  const tree = elements(component(props) as ReactNode);
  const audio = tree.find((element) => element.type === "audio");
  if (audio) (audio.props.ref as { current: unknown }).current = sound;
  for (const effect of hooks.effects.splice(0)) effect();
  return tree;
}

const noticeName = (tree: Element[]) =>
  tree.find((element) => element.type === MediaNotice)?.props.name;
const hasNotice = (tree: Element[]) => tree.some((element) => element.type === MediaNotice);

beforeEach(() => {
  hooks.values = [];
  hooks.deps.clear();
  hooks.effects = [];
  hooks.cleanups.clear();
  sound.readyState = 0;
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
});

afterEach(() => vi.unstubAllGlobals());

describe("a missing sound", () => {
  const show = (src: string) => render(AudioBlock, { src, title: "talk.mp3" });
  const controls = (tree: Element[]) =>
    tree.find((element) => element.props.className === "audio-block-controls");

  it("shows the notice instead of the player until a new source arrives", () => {
    expect(hasNotice(show("/a"))).toBe(false);

    sound.dispatchEvent(new Event("error"));
    const missing = show("/a");
    expect(noticeName(missing)).toBe("talk.mp3");
    expect(controls(missing)?.props.hidden).toBe(true);

    const replaced = show("/b");
    expect(hasNotice(replaced)).toBe(false);
    expect(controls(replaced)?.props.hidden).toBe(false);
  });

  it("brings the player back when the same source loads later", () => {
    show("/a");
    sound.dispatchEvent(new Event("error"));
    expect(hasNotice(show("/a"))).toBe(true);

    sound.dispatchEvent(new Event("loadedmetadata"));
    expect(hasNotice(show("/a"))).toBe(false);
  });

  it("keeps the player when the connection drops during playback", () => {
    show("/a");
    sound.readyState = 2;
    sound.dispatchEvent(new Event("error"));
    expect(hasNotice(show("/a"))).toBe(false);
  });

  it("never shows the notice while the sound uploads", () => {
    show("uploading:1");
    sound.dispatchEvent(new Event("error"));
    expect(hasNotice(show("uploading:1"))).toBe(false);
  });
});

describe("a missing picture", () => {
  const onScale = vi.fn();
  const onCaption = vi.fn();
  const show = (src: string, alt = "plan.png") =>
    render(ResizableImage, {
      src,
      alt,
      caption: "Our plan",
      ratio: 1,
      selected: true,
      editable: true,
      onScale,
      onCaption,
    });
  const image = (tree: Element[]) => tree.find((element) => element.type === "img")!;
  const fail = (tree: Element[]) => (image(tree).props.onError as () => void)();
  const load = (tree: Element[]) =>
    (image(tree).props.onLoad as (event: unknown) => void)({
      currentTarget: { naturalWidth: 400, naturalHeight: 300 },
    });

  it("shows the notice until a new source arrives and never edits the note", () => {
    const first = show("/a");
    expect(hasNotice(first)).toBe(false);

    fail(first);
    const missing = show("/a");
    expect(noticeName(missing)).toBe("plan.png");
    expect(image(missing).props.hidden).toBe(true);
    expect(missing.some((element) => element.type === "figcaption")).toBe(true);
    expect(missing.some((element) => element.props.role === "toolbar")).toBe(true);

    const replaced = show("/b");
    expect(hasNotice(replaced)).toBe(false);
    expect(image(replaced).props.hidden).toBe(false);
    expect(onScale).not.toHaveBeenCalled();
    expect(onCaption).not.toHaveBeenCalled();
  });

  it("comes back when the same source loads later", () => {
    fail(show("/a"));
    const missing = show("/a");
    expect(hasNotice(missing)).toBe(true);

    load(missing);
    expect(hasNotice(show("/a"))).toBe(false);
  });

  it("does not take a stored image size for a file name", () => {
    fail(show("/a", "0.50"));
    const missing = show("/a", "0.50");
    expect(hasNotice(missing)).toBe(true);
    expect(noticeName(missing)).toBeUndefined();
  });
});

describe("a missing video", () => {
  function show(src: string, kind: string) {
    hooks.playback = { kind };
    const content = VideoBlock({ src, title: "demo.mp4" }) as ReactElement<{ src: string }>;
    return {
      key: content.key,
      tree: render(content.type as FunctionComponent<object>, content.props),
    };
  }

  it("shows the notice, and a new source starts from scratch", () => {
    const missing = show("/a", "unavailable");
    expect(noticeName(missing.tree)).toBe("demo.mp4");
    expect(hasNotice(show("/a", "original").tree)).toBe(false);
    expect(show("/b", "original").key).not.toBe(missing.key);
  });

  it("never shows the notice while the video uploads", () => {
    expect(hasNotice(show("uploading:1", "unavailable").tree)).toBe(false);
  });
});

describe("MediaNotice", () => {
  const html = (name?: string) =>
    renderToStaticMarkup(createElement(MediaNotice, { kind: "audio", name }));

  it("names the file and says it is not available", () => {
    expect(html("talk.mp3")).toContain("talk.mp3");
    expect(html("talk.mp3")).toContain("This file is not available.");
  });

  it("falls back to the kind of the file", () => {
    expect(html("")).toContain("Audio");
  });
});
