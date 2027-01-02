import type { FileRef, MediaSource } from "@shared/media/mediaSource";

export type Track = { kind: "video" | "audio"; source: MediaSource };

export type Progress = { playing: boolean; waiting: boolean; position: number; duration: number };

export type Phase =
  | "starting"
  | "ready"
  /** The server still makes a copy this phone can play. */
  | "preparing"
  | "failed"
  /** No way to play this video here. */
  | "unplayable";

export type PlaybackState<View> = Progress & { phase: Phase; view: View | null };

/** The native player behind a track, video or sound. */
export type Player<View> = {
  view: View | null;
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  position: () => number;
  release: () => void;
};

export type PlayerEvents = {
  onReady: () => void;
  onProgress: (change: Partial<Progress>) => void;
  onEnd: () => void;
  onError: () => void;
};

export type PlayableCopy =
  | { state: "ready"; version: number }
  | { state: "preparing" }
  | { state: "none" };

type Deps<View> = {
  open: (track: Track, copyVersion: number | undefined, events: PlayerEvents) => Player<View>;
  renewLogin: () => Promise<unknown>;
  copyOf: (file: FileRef) => Promise<PlayableCopy>;
};

/** Whoever shows a track on screen. Two places with one track are two owners. */
type Owner = object;

type Run<View> = {
  id: string;
  track: Track;
  /** Null for the moment between two places, when an edit of the text moves the track. */
  owner: Owner | null;
  player: Player<View> | null;
  /** Events of an older player of this run mean nothing any more. */
  attempt: object;
  /** What the person asked for, while the player cannot do it yet. */
  wanted: boolean;
  ended: boolean;
  copyVersion: number | undefined;
  renewedAt: number | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  state: PlaybackState<View>;
};

const COPY_POLL_MS = 5000;
// An error this far behind the last one is a login that ran out again, no broken file.
const RENEW_AGAIN_AFTER_SECONDS = 30;

export function trackId({ kind, source }: Track): string {
  const place =
    "file" in source ? `${source.file.organizationId}/${source.file.fileId}` : source.uri;
  return `${kind}:${place}`;
}

/**
 * Everything that plays inside of the app. There is one player at a time and a new one ends the one
 * before, so a page full of videos costs no more than a page with one. A player belongs to its
 * track: when an edit moves the track to another place of the text, it plays on there.
 */
export function createPlayback<View>({ open, renewLogin, copyOf }: Deps<View>) {
  let run: Run<View> | null = null;
  const places = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  const change = (of: Run<View>, next: Partial<PlaybackState<View>>) => {
    if (run !== of) return;
    of.state = { ...of.state, ...next };
    emit();
  };

  const close = () => {
    if (!run) return;
    const { id, player, ended, state, timer } = run;
    run = null;
    clearTimeout(timer);
    places.set(
      id,
      ended ? 0 : state.phase === "ready" && player ? player.position() : state.position,
    );
    player?.release();
    emit();
  };

  const openPlayer = (of: Run<View>, start: number) => {
    const attempt = {};
    of.attempt = attempt;
    of.player?.release();
    const live = () => run === of && of.attempt === attempt;
    of.player = open(of.track, of.copyVersion, {
      onReady: () => {
        if (!live()) return;
        if (start > 0) of.player?.seek(start);
        if (of.wanted) of.player?.play();
        change(of, { phase: "ready" });
      },
      onProgress: (progress) => {
        if (!live()) return;
        if (progress.playing !== undefined) of.wanted = progress.playing;
        if (progress.playing) of.ended = false;
        change(of, progress);
      },
      onEnd: () => {
        if (!live()) return;
        of.ended = true;
        of.wanted = false;
        change(of, { playing: false });
      },
      onError: () => {
        if (!live()) return;
        of.attempt = {};
        void recover(of, of.state.phase === "ready" ? (of.player?.position() ?? start) : start);
      },
    });
    change(of, { phase: "starting", position: start, view: of.player.view, playing: of.wanted });
  };

  const fail = (of: Run<View>, phase: Phase) => {
    of.player?.release();
    of.player = null;
    change(of, { phase, view: null, playing: false, waiting: false });
  };

  const findCopy = async (of: Run<View>, file: FileRef, at: number) => {
    const copy = await copyOf(file).catch(() => null);
    if (run !== of) return;
    if (!copy) return fail(of, "failed");
    if (copy.state === "none") return fail(of, "unplayable");
    if (copy.state === "ready") {
      of.copyVersion = copy.version;
      of.renewedAt = null;
      return openPlayer(of, at);
    }
    if (of.state.phase !== "preparing") fail(of, "preparing");
    of.timer = setTimeout(() => void findCopy(of, file, at), COPY_POLL_MS);
  };

  const recover = async (of: Run<View>, at: number) => {
    const { kind, source } = of.track;
    if (!("file" in source)) return fail(of, "failed");
    if (of.renewedAt === null || at > of.renewedAt + RENEW_AGAIN_AFTER_SECONDS) {
      of.renewedAt = at;
      change(of, { phase: "starting", position: at });
      const renewed = await renewLogin().catch(() => false);
      if (run !== of) return;
      return renewed ? openPlayer(of, at) : fail(of, "failed");
    }
    if (kind === "audio" || of.copyVersion !== undefined) return fail(of, "failed");
    await findCopy(of, source.file, at);
  };

  const ownRun = (owner: Owner) => (run?.owner === owner ? run : null);

  const start = (track: Track, owner: Owner) => {
    const id = trackId(track);
    close();
    const position = places.get(id) ?? 0;
    run = {
      id,
      track,
      owner,
      player: null,
      attempt: {},
      wanted: true,
      ended: false,
      copyVersion: undefined,
      renewedAt: null,
      timer: undefined,
      state: {
        phase: "starting",
        view: null,
        playing: true,
        waiting: false,
        position,
        duration: 0,
      },
    };
    openPlayer(run, position);
  };

  const pauseRun = (of: Run<View>) => {
    of.wanted = false;
    of.player?.pause();
    change(of, { playing: false });
  };

  const playRun = (of: Run<View>) => {
    if (of.ended) of.player?.seek(0);
    of.ended = false;
    of.wanted = true;
    if (of.state.phase === "ready") of.player?.play();
    change(of, { playing: true });
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** What plays at this owner. Null while nothing does. */
    get: (owner: Owner): PlaybackState<View> | null => ownRun(owner)?.state ?? null,

    /** Where a track goes on the next time, in seconds. */
    placeOf: (id: string) => places.get(id) ?? 0,

    /** Says that a track is on screen here. The result says that it left. */
    hold: (id: string, owner: Owner) => {
      if (run?.owner === null && run.id === id) {
        run.owner = owner;
        emit();
      }
      return () => {
        const left = ownRun(owner);
        if (!left) return;
        left.owner = null;
        // The new place of a track that moved takes it over in the same commit.
        setTimeout(() => {
          if (run === left && !left.owner) close();
        }, 0);
      };
    },

    play: (track: Track, owner: Owner) => {
      if (
        run?.id === trackId(track) &&
        (run.state.phase === "ready" || run.state.phase === "starting")
      ) {
        run.owner = owner;
        playRun(run);
      } else start(track, owner);
    },

    /** Without an owner whatever plays. */
    pause: (owner?: Owner) => {
      const of = owner ? ownRun(owner) : run;
      if (of?.state.playing) pauseRun(of);
    },

    seek: (track: Track, owner: Owner, seconds: number) => {
      const of = ownRun(owner);
      if (of?.state.phase === "ready") {
        of.ended = false;
        of.player?.seek(seconds);
        change(of, { position: seconds });
      } else if (!of) {
        places.set(trackId(track), seconds);
        emit();
      }
    },

    /** Lets go of a player that is silent, which gives its memory back, or of one that failed. */
    rest: (owner: Owner) => {
      const of = ownRun(owner);
      if (of && !of.state.playing) close();
    },

    /** For a file whose content is another one now. */
    forget: (id: string) => {
      if (run?.id === id) close();
      places.delete(id);
    },

    reset: () => {
      close();
      places.clear();
    },
  };
}
