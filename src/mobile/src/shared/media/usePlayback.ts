import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { NavigationContext } from "expo-router/react-navigation";
import type { MediaSource } from "@shared/media/mediaSource";
import { trackId } from "@shared/media/playback";
import type { Track } from "@shared/media/playback";
import { playback } from "@shared/media/players";

/** One video or sound on screen. Nothing of it costs memory before the person presses play. */
export function usePlayback(
  kind: Track["kind"],
  source: MediaSource,
  { near = true, version }: { near?: boolean; version?: number } = {},
) {
  const [owner] = useState<object>(() => ({}));
  const track = useMemo<Track>(() => ({ kind, source }), [kind, source]);
  const id = trackId(track);
  useLayoutEffect(() => playback.hold(id, owner), [id, owner]);

  const state = useSyncExternalStore(playback.subscribe, () => playback.get(owner));
  const place = useSyncExternalStore(playback.subscribe, () => playback.placeOf(id));

  // Pages stay mounted below others and in other tabs. Call chat is no page and has none.
  const navigation = useContext(NavigationContext);
  useEffect(
    () => navigation?.addListener("blur", () => playback.pause(owner)),
    [navigation, owner],
  );

  const silent = state?.phase === "ready" && !state.playing;
  useEffect(() => {
    if (!near && silent) playback.rest(owner);
  }, [near, silent, owner]);

  const shownVersion = useRef(version);
  useEffect(() => {
    if (version === undefined) return;
    if (shownVersion.current !== undefined && shownVersion.current !== version) playback.forget(id);
    shownVersion.current = version;
  }, [id, version]);

  return useMemo(
    () => ({
      state,
      /** Where it is, or where it goes on after a press. */
      position: state?.position ?? place,
      play: () => playback.play(track, owner),
      toggle: () => (state?.playing ? playback.pause(owner) : playback.play(track, owner)),
      seek: (seconds: number) => playback.seek(track, owner, seconds),
      /** After it the play button stands there again. */
      rest: () => playback.rest(owner),
    }),
    [state, place, track, owner],
  );
}

export type Playing = ReturnType<typeof usePlayback>;
