import { createAudioPlayer } from "expo-audio";
import { createVideoPlayer } from "expo-video";
import type { VideoPlayer } from "expo-video";
import { PlaybackStatus, TranscodeStatus } from "@uniffy/proto/files/v1/files_pb";
import { queryClient } from "@core/api/queryClient";
import { refreshSession } from "@core/auth/refresh";
import { onAuthBoundary } from "@core/auth/sessionEvents";
import { streamRequest } from "@shared/media/mediaRequest";
import type { MediaRequest } from "@shared/media/mediaRequest";
import { createPlayback } from "@shared/media/playback";
import type { Player, PlayerEvents } from "@shared/media/playback";
import { fileOptions } from "@shared/media/useFile";

const AUDIO_UPDATE_MS = 250;
// A view that still holds a released player ends the app, so its removal has to come first.
const VIEW_REMOVAL_MS = 300;

function openAudio(request: MediaRequest, events: PlayerEvents): Player<VideoPlayer> {
  const player = createAudioPlayer(request, { updateInterval: AUDIO_UPDATE_MS });
  let ready = false;
  const subscription = player.addListener("playbackStatusUpdate", (status) => {
    if (status.error) {
      events.onError();
      return;
    }
    if (status.isLoaded && !ready) {
      ready = true;
      events.onProgress({ duration: status.duration || 0 });
      events.onReady();
      return;
    }
    if (!ready) return;
    events.onProgress({
      playing: status.playing,
      waiting: status.isBuffering,
      position: status.currentTime,
      duration: status.duration || 0,
    });
    if (status.didJustFinish) events.onEnd();
  });
  return {
    view: null,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: (seconds) => void player.seekTo(seconds),
    position: () => player.currentTime,
    release: () => {
      subscription.remove();
      player.pause();
      player.remove();
      player.release();
    },
  };
}

function openVideo(request: MediaRequest, events: PlayerEvents): Player<VideoPlayer> {
  const player = createVideoPlayer(null);
  let ready = false;
  const subscriptions = [
    player.addListener("statusChange", ({ status }) => {
      if (status === "error") events.onError();
      if (status === "loading") events.onProgress({ waiting: true });
      if (status !== "readyToPlay") return;
      events.onProgress({ waiting: false, duration: player.duration || 0 });
      if (ready) return;
      ready = true;
      events.onReady();
    }),
    player.addListener("playingChange", ({ isPlaying }) => {
      // A video that waits for its next part still plays to the person.
      if (!ready || (!isPlaying && player.status === "loading")) return;
      events.onProgress({ playing: isPlaying });
    }),
    player.addListener("playToEnd", () => {
      // Android also says so of a player that has nothing to play yet.
      if (ready) events.onEnd();
    }),
  ];
  void player.replaceAsync(request).catch(events.onError);
  return {
    view: player,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: (seconds) => {
      player.currentTime = seconds;
    },
    position: () => player.currentTime,
    release: () => {
      for (const subscription of subscriptions) subscription.remove();
      player.pause();
      setTimeout(() => player.release(), VIEW_REMOVAL_MS);
    },
  };
}

const MAKING_PLAYBACK: readonly PlaybackStatus[] = [
  PlaybackStatus.PENDING,
  PlaybackStatus.PROCESSING,
];
const TRANSCODING: readonly TranscodeStatus[] = [
  TranscodeStatus.PENDING,
  TranscodeStatus.PROCESSING,
];

export const playback = createPlayback<VideoPlayer>({
  open: ({ kind, source }, copyVersion, events) =>
    (kind === "video" ? openVideo : openAudio)(streamRequest(source, copyVersion), events),
  renewLogin: refreshSession,
  copyOf: async ({ organizationId, fileId }) => {
    const file = await queryClient.fetchQuery({
      ...fileOptions(organizationId, fileId),
      staleTime: 0,
    });
    if (file.playbackStatus === PlaybackStatus.COMPLETED) {
      return { state: "ready", version: file.version };
    }
    return MAKING_PLAYBACK.includes(file.playbackStatus) ||
      TRANSCODING.includes(file.transcodeStatus)
      ? { state: "preparing" }
      : { state: "none" };
  },
});

onAuthBoundary(() => playback.reset());
