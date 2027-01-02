import { canPublishInCall, AUDIENCE_MESSAGE } from "@features/calls/callPublishing";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Phone,
  Microphone,
  MicrophoneSlash,
  VideoCamera,
  VideoCameraSlash,
  CameraRotate,
  CaretDown,
  ArrowsOut,
  ArrowsIn,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { LocalVideoTrack } from "livekit-client";
import { useCall } from "@features/calls/CallContext";
import { useAuth } from "@core/providers/AuthContext";
import { useActiveCall } from "@features/calls/useCallsState";
import { ensureCallPermissions } from "@features/calls/callPermissions";
import { callErrorMessage } from "@features/calls/callErrors";
import {
  loadLivekitClient,
  LocalVideoPreview,
  showAudioRoutePicker,
  startPreviewAudio,
  stopPreviewAudio,
} from "@features/calls/livekit";
import { audioRouteIcon } from "@features/calls/components/AudioRouteSheet";
import { useAudioOutputs } from "@features/calls/useAudioOutputs";
import { useCameraFit, getJoinMediaPreferences } from "@features/calls/callPrefs";
import { ZoomableStage } from "@features/calls/components/ZoomableStage";
import { useChannels } from "@features/chat/useChat";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { TextField } from "@shared/components/TextField";
import { TopAppBar } from "@shared/components/TopAppBar";
import { useTheme } from "@shared/hooks/useTheme";
import { floatingGap } from "@shared/navigation/barInsets";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";
import { Touch } from "@shared/components/Touch";

// The keyboard library has no web part.
const Scroller = Platform.OS === "web" ? ScrollView : KeyboardAwareScrollView;

// Rendered in the main window as a flow child that replaces the router content,
// the same shape as CallScreen: RTCView paints no frames inside a native Modal
// on iOS, so the camera preview cannot live in a BottomSheet. Nothing may be
// stacked over it either - a Modal above the preview detaches its video surface
// for good, which is why the audio routes are an inline list.
function PreJoinContent({
  defaults,
}: {
  defaults: Awaited<ReturnType<typeof getJoinMediaPreferences>>;
}) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  // Leaves the toggles and the name in sight on a short phone.
  const previewHeight = Math.min(260, useWindowDimensions().height * 0.3);
  const { user } = useAuth();
  const {
    prejoinTarget,
    closePrejoin,
    joinChannelCall,
    joinCallById,
    session,
    available,
    callsDisabledMessage,
    retryAvailability,
    showFeedback,
  } = useCall();
  const channelId = prejoinTarget?.channelId;
  const activeCall = useActiveCall(channelId);
  const audience = !canPublishInCall(activeCall, user?.id ?? "");
  const { channels } = useChannels();
  const channel = channels.find((c) => c.id === channelId);
  const channelName = prejoinTarget?.channelName ?? channel?.displayName ?? "this channel";
  // While a call is live it owns the audio session and the camera, so the
  // preview must not start either; a different channel cannot be joined at all
  // until that call is left.
  const inCall = session.status !== "idle";
  const busyElsewhere = inCall && session.channelId !== channelId;

  const [callTitle, setCallTitle] = useState("");
  const [micOn, setMicOn] = useState(defaults.mic);
  const [cameraOn, setCameraOn] = useState(defaults.camera);
  const [facing, setFacing] = useState<"user" | "environment">(defaults.facing);
  const [previewTrack, setPreviewTrack] = useState<LocalVideoTrack | null>(null);
  const [routeOpen, setRouteOpen] = useState(false);
  // Routes are only enumerable once the audio session is actually running, so the
  // query waits on this rather than racing the start.
  const [audioReady, setAudioReady] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The call starts its own audio session on the join path; tearing the preview's
  // down afterwards would take the live call's session with it.
  const joinedRef = useRef(false);

  const { outputs, selected, select: selectRoute } = useAudioOutputs(audioReady);
  const [cameraFit, setCameraFit] = useCameraFit();
  const activeRoute = outputs.find((route) => route.id === selected) ?? outputs[0];

  useEffect(() => {
    if (inCall) return;
    joinedRef.current = false;
    let cancelled = false;
    void startPreviewAudio()
      .then(() => {
        if (!cancelled) setAudioReady(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      setAudioReady(false);
      if (!joinedRef.current) void stopPreviewAudio().catch(() => {});
    };
  }, [inCall]);

  // The preview is released as soon as a join starts, before the call opens its
  // own camera: a device holds one capture at a time, and losing that race puts
  // the user in the call with no camera and no message. A failed join brings
  // the preview back.
  useEffect(() => {
    if (!cameraOn || audience || inCall || joining) return;
    let cancelled = false;
    let created: LocalVideoTrack | null = null;
    void (async () => {
      const livekit = loadLivekitClient();
      if (!livekit) return;
      const granted = await ensureCallPermissions({ mic: false, camera: true });
      if (cancelled) return;
      if (!granted.cameraGranted) {
        setError(callErrorMessage(null, "camera"));
        setCameraOn(false);
        return;
      }
      try {
        const track = await livekit.createLocalVideoTrack({ facingMode: facing });
        if (cancelled) {
          await track.stop();
          return;
        }
        created = track;
        setPreviewTrack(track);
      } catch (captureError) {
        setError(callErrorMessage(captureError, "camera"));
        setCameraOn(false);
      }
    })();
    return () => {
      cancelled = true;
      void created?.stop();
      setPreviewTrack(null);
    };
  }, [cameraOn, audience, facing, inCall, joining]);

  const others = (activeCall?.participants ?? []).filter((p) => p.userId !== user?.id);
  // An audience member joins with neither, whatever the saved defaults say.
  const micShown = micOn && !audience;
  const cameraShown = cameraOn && !audience;

  const join = async () => {
    if (!channelId || joining || busyElsewhere || !available) return;
    setJoining(true);
    setError(null);
    try {
      const granted = await ensureCallPermissions({
        mic: micOn && !audience,
        camera: cameraOn && !audience,
      });
      const media = {
        mic: !audience && micOn && granted.micGranted,
        camera: !audience && cameraOn && granted.cameraGranted,
        facing,
      };
      if (!audience && micOn && !granted.micGranted) {
        showFeedback(callErrorMessage(null, "microphone"));
      }
      if (!audience && cameraOn && !granted.cameraGranted)
        showFeedback(callErrorMessage(null, "camera"));
      joinedRef.current = true;
      // The live map wins over the id captured at open time: a call that started
      // while this screen was up is the one to join.
      const callId = prejoinTarget?.callId ?? activeCall?.id;
      if (callId) {
        await joinCallById(callId, channelId, media);
      } else {
        await joinChannelCall(channelId, media, {
          calendarEventId: prejoinTarget?.calendarEventId,
          title: callTitle.trim() || undefined,
        });
      }
      closePrejoin();
    } catch (joinError) {
      joinedRef.current = false;
      setError(callErrorMessage(joinError));
      setJoining(false);
    }
  };

  if (!prejoinTarget) return null;

  const starts = !activeCall && !prejoinTarget.callId;
  const canJoin = !joining && !busyElsewhere && available;

  return (
    <View style={[styles.root, { backgroundColor: T.pageBg }]}>
      <TopAppBar
        title={activeCall ? "Join call" : "Start call"}
        subtitle={channelName}
        navigation={{ kind: "back", onPress: closePrejoin }}
      />
      <Scroller
        style={styles.scroll}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.preview, { backgroundColor: T.surface, height: previewHeight }]}>
          {cameraOn && previewTrack ? (
            // Pinch magnifies what is on screen; it cannot widen the lens, so the
            // fit toggle beside it is what actually recovers the cropped edges.
            <ZoomableStage trackKey={`${facing}:${cameraFit}`} style={styles.previewVideo}>
              <LocalVideoPreview
                track={previewTrack}
                style={styles.previewVideo}
                objectFit={cameraFit === "fit" ? "contain" : "cover"}
                mirror={facing === "user"}
              />
            </ZoomableStage>
          ) : (
            <Avatar
              name={user?.fullName ?? ""}
              avatarUrl={user?.avatarUrl ?? undefined}
              size={88}
            />
          )}
          {cameraOn && previewTrack ? (
            <View style={styles.previewButtons}>
              <PreviewButton
                icon={cameraFit === "fit" ? ArrowsOut : ArrowsIn}
                label={
                  cameraFit === "fit"
                    ? "Fill the frame, cropping the edges"
                    : "Fit the whole camera frame"
                }
                onPress={() => setCameraFit(cameraFit === "fit" ? "fill" : "fit")}
              />
              <PreviewButton
                icon={CameraRotate}
                label={
                  facing === "user" ? "Switch to the back camera" : "Switch to the front camera"
                }
                onPress={() => setFacing((v) => (v === "user" ? "environment" : "user"))}
              />
            </View>
          ) : null}
        </View>

        <View style={styles.toggles}>
          <MediaToggle
            on={micShown}
            label="Microphone"
            icons={[Microphone, MicrophoneSlash]}
            disabled={audience}
            onPress={() => setMicOn((v) => !v)}
          />
          <MediaToggle
            on={cameraShown}
            label="Camera"
            icons={[VideoCamera, VideoCameraSlash]}
            disabled={audience}
            onPress={() => setCameraOn((v) => !v)}
          />
        </View>

        {others.length > 0 ? (
          <View style={styles.people}>
            <View style={styles.faces}>
              {others.slice(0, 5).map((p) => (
                <View key={p.identity} style={[styles.face, { borderColor: T.pageBg }]}>
                  <Avatar name={p.displayName} avatarUrl={p.avatarUrl ?? undefined} size={28} />
                </View>
              ))}
            </View>
            <AppText variant="callout" tone="secondary" numberOfLines={1} style={styles.peopleText}>
              {others.length === 1
                ? `${others[0].displayName} is here`
                : `${others.length} people are here`}
            </AppText>
          </View>
        ) : (
          <AppText variant="callout" tone="secondary" style={styles.people}>
            Nobody is here yet. Members get a notice.
          </AppText>
        )}

        {audience ? (
          <AppText variant="callout" accessibilityLiveRegion="polite" style={styles.people}>
            {AUDIENCE_MESSAGE}
          </AppText>
        ) : null}

        {starts ? (
          <TextField
            label="Call name"
            help="Shown in the call history. Optional."
            value={callTitle}
            onChangeText={setCallTitle}
            placeholder={prejoinTarget.calendarEventId ? "Use event title" : "Checkout debugging"}
            maxLength={500}
            editable={!joining}
            style={styles.field}
          />
        ) : null}

        {activeRoute ? (
          <ListGroup>
            {routeOpen ? (
              outputs.map((route) => (
                <ListRow
                  key={route.id}
                  icon={audioRouteIcon(route.id)}
                  title={route.label}
                  selected={route.id === activeRoute.id}
                  onPress={() => {
                    selectRoute(route.id);
                    setRouteOpen(false);
                  }}
                />
              ))
            ) : (
              <ListRow
                icon={audioRouteIcon(activeRoute.id)}
                title="Audio output"
                value={activeRoute.label}
                trailing={<CaretDown size={20} color={T.textDim} />}
                onPress={() => setRouteOpen(true)}
                accessibilityHint="Shows the other outputs"
              />
            )}
            {/* iOS only ever reports two routes of its own; headsets, Bluetooth
                and AirPlay are chosen through the system picker. */}
            {routeOpen && Platform.OS === "ios" ? (
              <ListRow
                icon={HEADER_ICONS.more.Icon}
                title="More outputs"
                accessibilityHint="Opens the audio picker of the system"
                onPress={() => {
                  setRouteOpen(false);
                  void showAudioRoutePicker().catch(() => {});
                }}
              />
            ) : null}
          </ListGroup>
        ) : null}
      </Scroller>

      <View style={[styles.footer, { paddingBottom: floatingGap(insets.bottom) }]}>
        {busyElsewhere ? (
          <AppText variant="footnote" tone="secondary" style={styles.notice}>
            Leave the current call before you join another one.
          </AppText>
        ) : null}
        {callsDisabledMessage ? (
          <View accessibilityLiveRegion="polite" style={styles.noticeBlock}>
            <AppText variant="footnote" tone="secondary" style={styles.notice}>
              {callsDisabledMessage}
            </AppText>
            <Button
              kind="plain"
              size="small"
              label="Check again"
              accessibilityLabel="Check call availability again"
              onPress={retryAvailability}
            />
          </View>
        ) : null}
        {error ? (
          <View accessibilityLiveRegion="polite" style={styles.noticeBlock}>
            <AppText variant="footnote" tone="danger" style={styles.notice}>
              {error}
            </AppText>
            {/settings/i.test(error) ? (
              <Button
                kind="plain"
                size="small"
                label="Open settings"
                accessibilityLabel="Open app settings"
                onPress={() => void Linking.openSettings().catch(() => {})}
              />
            ) : null}
          </View>
        ) : null}
        <Button
          full
          icon={Phone}
          label={activeCall ? "Join call" : "Start call"}
          accessibilityLabel="Join call"
          busy={joining}
          disabled={!canJoin}
          onPress={() => void join()}
        />
      </View>
    </View>
  );
}

/** Drawn over the picture of the camera, which can have any color. */
function PreviewButton({
  icon: Icon,
  label,
  onPress,
}: {
  icon: PhosphorIcon;
  label: string;
  onPress: () => void;
}) {
  return (
    <Touch
      style={styles.previewButton}
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={20} color="#ffffff" />
    </Touch>
  );
}

function MediaToggle({
  on,
  label,
  icons: [OnIcon, OffIcon],
  disabled,
  onPress,
}: {
  on: boolean;
  label: string;
  icons: [PhosphorIcon, PhosphorIcon];
  disabled: boolean;
  onPress: () => void;
}) {
  const T = useTheme();
  const Icon = on ? OnIcon : OffIcon;
  return (
    <Touch
      style={[
        styles.toggle,
        { backgroundColor: on ? T.accentSoft : T.surface },
        disabled && styles.toggleDisabled,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
      accessibilityLabel={label}
      accessibilityHint={disabled ? AUDIENCE_MESSAGE : undefined}
    >
      <Icon size={24} color={on ? T.accentText : T.textDim} weight={on ? "fill" : "regular"} />
      <View style={styles.toggleText}>
        <AppText variant="subhead" weight="semibold" numberOfLines={1}>
          {label}
        </AppText>
        <AppText variant="footnote" tone={on ? "accent" : "secondary"}>
          {on ? "On" : "Off"}
        </AppText>
      </View>
    </Touch>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  scroll: { flex: 1 },
  body: { paddingTop: SPACE.sm, paddingBottom: SPACE.xxl, gap: SPACE.lg },
  preview: {
    marginHorizontal: GUTTER,
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  previewVideo: { ...StyleSheet.absoluteFill },
  previewButtons: {
    position: "absolute",
    right: SPACE.md,
    bottom: SPACE.md,
    flexDirection: "row",
    gap: SPACE.md,
  },
  previewButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  toggles: { flexDirection: "row", gap: SPACE.md, paddingHorizontal: GUTTER },
  toggle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 64,
    paddingHorizontal: SPACE.lg,
    borderRadius: perPlatform(RADIUS.card),
    borderCurve: "continuous",
  },
  toggleDisabled: { opacity: 0.4 },
  toggleText: { flex: 1, minWidth: 0 },
  people: { flexDirection: "row", alignItems: "center", paddingHorizontal: GUTTER },
  faces: { flexDirection: "row", paddingRight: SPACE.lg },
  face: { marginRight: -SPACE.sm, borderWidth: 2, borderRadius: 16 },
  peopleText: { flex: 1 },
  field: { marginHorizontal: GUTTER },
  footer: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, gap: SPACE.sm },
  noticeBlock: { alignItems: "center" },
  notice: { textAlign: "center" },
});

export function PreJoinScreen() {
  const T = useTheme();
  const [defaults, setDefaults] = useState<Awaited<
    ReturnType<typeof getJoinMediaPreferences>
  > | null>(null);
  useEffect(() => {
    let active = true;
    void getJoinMediaPreferences().then((value) => {
      if (active) setDefaults(value);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!defaults) {
    return (
      <View style={[styles.loading, { backgroundColor: T.pageBg }]}>
        <ActivityIndicator color={T.textDim} accessibilityLabel="Loading call preferences" />
      </View>
    );
  }
  return <PreJoinContent defaults={defaults} />;
}
