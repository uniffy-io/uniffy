import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayback, trackId } from "@shared/media/playback";
import type { PlayableCopy, PlayerEvents, Track } from "@shared/media/playback";

const file = (fileId: string) => ({ file: { organizationId: "O", fileId } });
const SOUND: Track = { kind: "audio", source: file("sound") };
const OTHER_SOUND: Track = { kind: "audio", source: file("other") };
const VIDEO: Track = { kind: "video", source: file("video") };
const FOREIGN: Track = { kind: "video", source: { uri: "https://example.com/clip.mp4" } };

type Fake = {
  track: Track;
  copyVersion: number | undefined;
  events: PlayerEvents;
  calls: string[];
  at: number;
  released: boolean;
};

function setup(copies: (PlayableCopy | Error)[] = []) {
  const players: Fake[] = [];
  const renewLogin = vi.fn(async (): Promise<unknown> => ({}));
  const playback = createPlayback<Fake>({
    open: (track, copyVersion, events) => {
      const fake: Fake = { track, copyVersion, events, calls: [], at: 0, released: false };
      players.push(fake);
      return {
        view: fake,
        play: () => fake.calls.push("play"),
        pause: () => fake.calls.push("pause"),
        seek: (seconds) => {
          fake.calls.push(`seek ${seconds}`);
          fake.at = seconds;
        },
        position: () => fake.at,
        release: () => {
          fake.released = true;
        },
      };
    },
    renewLogin,
    copyOf: async () => {
      const copy = copies.shift();
      if (!copy || copy instanceof Error) throw copy ?? new Error("no copy");
      return copy;
    },
  });
  const start = (track: Track, owner: object) => {
    playback.play(track, owner);
    const player = players[players.length - 1];
    player.events.onReady();
    player.events.onProgress({ playing: true });
    return player;
  };
  return { playback, players, renewLogin, start };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  return () => {
    vi.useRealTimers();
  };
});

describe("one player at a time", () => {
  it("makes a player at the press and none before", () => {
    const { playback, players } = setup();
    playback.hold(trackId(SOUND), {});
    expect(players).toHaveLength(0);
    playback.play(SOUND, {});
    expect(players).toHaveLength(1);
  });

  it("ends the first one when a second one starts, and goes on there later", () => {
    const { playback, players, start } = setup();
    const [first, second] = [{}, {}];
    start(SOUND, first).at = 12;
    start(OTHER_SOUND, second);
    expect(players[0].released).toBe(true);
    expect(playback.get(first)).toBeNull();
    expect(playback.get(second)?.playing).toBe(true);
    expect(playback.placeOf(trackId(SOUND))).toBe(12);
    expect(start(SOUND, first).calls).toEqual(["seek 12", "play"]);
  });

  it("begins a finished one from its start", () => {
    const { playback, start } = setup();
    const owner = {};
    const player = start(SOUND, owner);
    player.at = 31;
    player.events.onEnd();
    expect(playback.get(owner)?.playing).toBe(false);
    playback.play(SOUND, owner);
    expect(player.calls).toEqual(["play", "seek 0", "play"]);
    player.events.onEnd();
    playback.rest(owner);
    expect(playback.placeOf(trackId(SOUND))).toBe(0);
  });

  it("stays silent when it was paused before it could play", () => {
    const { playback, players } = setup();
    const owner = {};
    playback.play(SOUND, owner);
    playback.pause();
    players[0].events.onReady();
    expect(players[0].calls).not.toContain("play");
    expect(playback.get(owner)).toMatchObject({ phase: "ready", playing: false });
  });
});

describe("a track that moves in the text", () => {
  it("plays on at its new place", () => {
    const { playback, players, start } = setup();
    const [before, after] = [{}, {}];
    const leave = playback.hold(trackId(VIDEO), before);
    start(VIDEO, before);
    leave();
    playback.hold(trackId(VIDEO), after);
    vi.runAllTimers();
    expect(players).toHaveLength(1);
    expect(players[0].released).toBe(false);
    expect(playback.get(after)?.playing).toBe(true);
  });

  it("ends when it is gone", () => {
    const { playback, players, start } = setup();
    const owner = {};
    const leave = playback.hold(trackId(VIDEO), owner);
    start(VIDEO, owner).at = 7;
    leave();
    vi.runAllTimers();
    expect(players[0].released).toBe(true);
    expect(playback.placeOf(trackId(VIDEO))).toBe(7);
  });

  it("is not taken over by a second place with the same file", () => {
    const { playback, start } = setup();
    const [first, second] = [{}, {}];
    playback.hold(trackId(SOUND), first);
    start(SOUND, first);
    playback.hold(trackId(SOUND), second);
    expect(playback.get(second)).toBeNull();
    playback.pause(second);
    expect(playback.get(first)?.playing).toBe(true);
  });
});

describe("memory", () => {
  it("keeps what plays and gives a paused player back", () => {
    const { playback, players, start } = setup();
    const owner = {};
    start(SOUND, owner);
    playback.rest(owner);
    expect(players[0].released).toBe(false);
    playback.pause(owner);
    playback.rest(owner);
    expect(players[0].released).toBe(true);
  });

  it("forgets everything of a session", () => {
    const { playback, players, start } = setup();
    start(SOUND, {}).at = 5;
    playback.reset();
    expect(players[0].released).toBe(true);
    expect(playback.placeOf(trackId(SOUND))).toBe(0);
  });
});

describe("errors", () => {
  it("goes on at the same place with a new login", async () => {
    const { playback, players, renewLogin, start } = setup();
    const owner = {};
    const first = start(SOUND, owner);
    first.at = 40;
    first.events.onError();
    await settle();
    expect(renewLogin).toHaveBeenCalledTimes(1);
    expect(first.released).toBe(true);
    players[1].events.onReady();
    expect(players[1].calls).toEqual(["seek 40", "play"]);
    expect(playback.get(owner)).toMatchObject({ phase: "ready", playing: true });
  });

  it("fails when a new login does not help, and renews again much later in the file", async () => {
    const { playback, players, renewLogin, start } = setup();
    const owner = {};
    start(SOUND, owner).events.onError();
    await settle();
    players[1].events.onReady();
    players[1].at = 3600;
    players[1].events.onError();
    await settle();
    expect(renewLogin).toHaveBeenCalledTimes(2);
    players[2].events.onError();
    await settle();
    expect(playback.get(owner)).toMatchObject({ phase: "failed", playing: false, view: null });
    expect(players).toHaveLength(3);
  });

  it("never renews the login for an address of another server", async () => {
    const { playback, renewLogin } = setup();
    const owner = {};
    playback.play(FOREIGN, owner);
    playback.get(owner)?.view?.events.onError();
    await settle();
    expect(renewLogin).not.toHaveBeenCalled();
    expect(playback.get(owner)?.phase).toBe("failed");
  });

  it("lets go of a failed one without playing it, and goes on at its place after a press", async () => {
    const { playback, players } = setup();
    const owner = {};
    playback.seek(FOREIGN, owner, 12);
    playback.play(FOREIGN, owner);
    players[0].events.onError();
    await settle();
    playback.rest(owner);
    expect(playback.get(owner)).toBeNull();
    expect(players).toHaveLength(1);
    expect(playback.placeOf(trackId(FOREIGN))).toBe(12);
  });

  it("waits for the copy the server makes of a video", async () => {
    const { playback, players, start } = setup([
      { state: "preparing" },
      { state: "ready", version: 3 },
    ]);
    const owner = {};
    start(VIDEO, owner).events.onError();
    await settle();
    players[1].events.onError();
    await settle();
    expect(playback.get(owner)?.phase).toBe("preparing");
    await vi.advanceTimersByTimeAsync(5000);
    expect(players[2].copyVersion).toBe(3);
    players[2].events.onReady();
    expect(playback.get(owner)?.phase).toBe("ready");
  });

  it("says when a video cannot play here", async () => {
    const { playback, players, start } = setup([{ state: "none" }]);
    const owner = {};
    start(VIDEO, owner).events.onError();
    await settle();
    players[1].events.onError();
    await settle();
    expect(playback.get(owner)?.phase).toBe("unplayable");
  });
});
