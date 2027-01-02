import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { IconTile } from "@shared/components/IconTile";
import { ProgressBar } from "@shared/components/ProgressBar";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { idFromUrn, urnTypeOf } from "@shared/lib/contentTypes";
import { openExternalLink } from "@shared/lib/externalLinks";
import { spokenActionProps } from "@shared/lib/spokenActions";
import type { SpokenAction } from "@shared/lib/spokenActions";
import { supportsThumbnail } from "@shared/media/fileUrls";
import { Thumbnail } from "@shared/media/Thumbnail";
import { cardFacts, cardLines, cardTitle, eventCall, hasCover } from "@shared/mentions/cardFacts";
import type { CardFact } from "@shared/mentions/cardFacts";
import { useJoinCall } from "@shared/mentions/joinCall";
import { accessStep, isMentionOver, mentionRoute } from "@shared/mentions/mentionFacts";
import { mentionIcon } from "@shared/mentions/mentionIcon";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { useMentionSheet } from "@shared/mentions/MentionSheet";
import type { MentionState } from "@shared/mentions/mentionState";
import { mentionStates, useMentionState } from "@shared/mentions/mentionStore";
import { useMentionClock } from "@shared/mentions/useMentionClock";
import { openRoute } from "@shared/navigation/openRoute";
import { useRequestAccess } from "@shared/permissions/useRequestAccess";
import { readableTint } from "@theme/contrast";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";

const WIDTH = 480;
const TILE = 40;
const COVER_ICON = 44;
const TITLE_LINES = 2;
const BAR = 8;
const LINE = TYPE.footnote.lineHeight;
const STEP_SLOP = (perPlatform(TOUCH) - LINE) / 2;

type MentionCardProps = {
  urn: string;
  /** The name the text was stored with. */
  label: string;
  place: MentionPlace;
};

/**
 * A mention as a block of its own. Its height follows from the reference and its stored name, never
 * from what the server says, so the text around it stays where it is.
 */
export const MentionCard = React.memo(function MentionCard({
  urn,
  label,
  place,
}: MentionCardProps) {
  const T = useTheme();
  const fills = useFills();
  const state = useMentionState(urn);
  const now = useMentionClock(urn, state);
  const openSheet = useMentionSheet();
  const leaveSheet = useLeaveSheet();
  const join = useJoin(urn, state, now);

  const availability = state?.availability;
  const gone = availability === "deleted";
  const closed = availability === "restricted" || availability === "unavailable";
  const title = cardTitle(urn, label, state);
  const facts = cardFacts(urn, state, now);
  const route = mentionRoute(urn, state);
  const showSheet = () => openSheet({ urn, label, place, look: "card" });
  const covered = hasCover(urn, label);

  const spoken: SpokenAction[] = [
    ...(join ? [{ label: "Join", onPress: join }] : []),
    { label: "Details", onPress: showSheet },
  ];
  return (
    <Touch
      onPress={gone ? undefined : route ? () => leaveSheet(() => openRoute(route)) : showSheet}
      onLongPress={gone ? undefined : showSheet}
      accessible
      accessibilityRole={gone ? "text" : "link"}
      accessibilityLabel={[title, ...facts.map(({ lead, text }) => `${lead?.text ?? ""}${text}`)]
        .filter(Boolean)
        .join(", ")}
      {...spokenActionProps(gone ? [] : spoken)}
      style={[
        styles.card,
        gone
          ? { borderColor: T.outline, borderStyle: "dashed" }
          : { borderColor: "transparent", backgroundColor: fills.group },
      ]}
    >
      <SurfaceLevelContext.Provider value={fills.groupLevel}>
        {covered ? <Cover urn={urn} state={state} /> : null}
        <View style={styles.row}>
          {covered ? null : <Tile urn={urn} state={state} />}
          <View style={styles.words}>
            <HeldLines lines={cardLines(urn)} />
            <View style={styles.content}>
              <AppText
                variant="callout"
                weight={gone ? "regular" : "semibold"}
                tone={gone || closed ? "secondary" : "primary"}
                numberOfLines={closed ? 1 : TITLE_LINES}
                style={[gone && styles.gone, isMentionOver(urn, state) && styles.over]}
              >
                {title}
              </AppText>
              <View style={styles.below}>
                <View style={[styles.facts, !closed && styles.cut]}>
                  {facts.map((fact, i) => (
                    <FactLine key={i} fact={fact} />
                  ))}
                  {state ? null : <WaitingLines count={cardLines(urn) - facts.length} />}
                  {closed ? <NextStep urn={urn} state={state} now={now} /> : null}
                </View>
                {join ? (
                  <Button size="small" label="Join" onPress={join} style={styles.join} />
                ) : null}
              </View>
            </View>
          </View>
        </View>
      </SurfaceLevelContext.Provider>
    </Touch>
  );
});

function useJoin(urn: string, state: MentionState | undefined, now: number): (() => void) | null {
  const joinCall = useJoinCall();
  const leaveSheet = useLeaveSheet();
  const call = eventCall(urn, state, now);
  if (!call) return null;
  if ("url" in call) return () => openExternalLink(call.url);
  if (!joinCall) return null;
  return () =>
    leaveSheet(() =>
      joinCall({ ...call, calendarEventId: idFromUrn(urn), channelName: state?.title ?? "" }),
    );
}

/** Empty lines that give the words their height, since only the system knows how high a line is. */
function HeldLines({ lines }: { lines: number }) {
  const rows = (count: number) => Array(count).fill("\u00a0").join("\n");
  return (
    <View
      style={styles.held}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <AppText variant="callout" weight="semibold">
        {rows(TITLE_LINES)}
      </AppText>
      {/* A title of two lines takes the place of the last fact. */}
      <AppText variant="footnote">{rows(lines - 1)}</AppText>
    </View>
  );
}

function FactLine({ fact: { lead, text, percent } }: { fact: CardFact }) {
  const T = useTheme();
  if (percent !== undefined) return <ProgressBar percent={percent} style={styles.progress} />;
  const color =
    lead?.tone === "accent"
      ? T.accentText
      : lead?.tone === "danger"
        ? T.red
        : readableTint(lead?.color, T).fg;
  return (
    <AppText variant="footnote" tone="secondary" numberOfLines={1}>
      {lead ? <Text style={[styles.lead, { color }]}>{lead.text}</Text> : null}
      {text}
    </AppText>
  );
}

/** Stands for the facts on their way. Without a network none are. */
function WaitingLines({ count }: { count: number }) {
  const fills = useFills();
  const offline = useOffline();
  if (offline) return null;
  return Array.from({ length: count }, (_, i) => (
    <View
      key={i}
      style={[styles.bar, { backgroundColor: fills.pressed, width: i % 2 === 0 ? "70%" : "45%" }]}
    />
  ));
}

/** What a reader can do about an item that is closed or got no answer. */
function NextStep({
  urn,
  state,
  now,
}: {
  urn: string;
  state: MentionState | undefined;
  now: number;
}) {
  const requestAccess = useRequestAccess();
  if (state?.availability === "unavailable") {
    return <Step label="Try again" onPress={() => mentionStates.askAbout(urn)} />;
  }
  if (!state?.canRequestAccess) return null;
  const { label, asks } = accessStep(state, now);
  return (
    <Step
      label={label}
      onPress={asks && !requestAccess.isPending ? () => requestAccess.mutate(urn) : undefined}
    />
  );
}

function Step({ label, onPress }: { label: string; onPress?: () => void }) {
  return (
    <Touch
      onPress={onPress}
      disabled={!onPress}
      hitSlop={{ top: STEP_SLOP, bottom: STEP_SLOP, right: SPACE.lg }}
      style={styles.step}
    >
      <AppText variant="footnote" weight="semibold" tone={onPress ? "accent" : "secondary"}>
        {label}
      </AppText>
    </Touch>
  );
}

/** The picture of a file, as far as the server has one and the reader may see it. */
function useThumbnail(urn: string, state: MentionState | undefined, fallback: React.ReactNode) {
  const { organizationId } = useAuth();
  const pictured =
    urnTypeOf(urn) === "FILE" &&
    state?.availability === "available" &&
    supportsThumbnail(state.mimeType);
  if (!pictured || !organizationId) return fallback;
  return (
    <Thumbnail
      fileId={idFromUrn(urn)}
      organizationId={organizationId}
      version={state.fileVersion}
      // A page is read from its top.
      contentPosition={state.mimeType === "application/pdf" ? "top" : "center"}
      fallback={fallback}
    />
  );
}

function CoverIcon({ icon: Icon }: { icon: PhosphorIcon }) {
  const T = useTheme();
  return <Icon size={COVER_ICON} color={T.textDim} />;
}

function Cover({ urn, state }: { urn: string; state: MentionState | undefined }) {
  const fills = useFills();
  const picture = useThumbnail(
    urn,
    state,
    state ? <CoverIcon icon={mentionIcon(urn, state)} /> : null,
  );
  return <View style={[styles.cover, { backgroundColor: fills.control }]}>{picture}</View>;
}

function Tile({ urn, state }: { urn: string; state: MentionState | undefined }) {
  const picture = useThumbnail(urn, state, <IconTile icon={mentionIcon(urn, state)} size={TILE} />);
  return <View style={styles.tile}>{picture}</View>;
}

const styles = StyleSheet.create({
  // A width of its own, so a bubble around it does not shrink to the words of the card.
  card: {
    width: WIDTH,
    maxWidth: "100%",
    borderWidth: 1,
    borderRadius: RADIUS.block,
    borderCurve: "continuous",
  },
  cover: {
    aspectRatio: 16 / 9,
    alignItems: "center",
    justifyContent: "center",
    borderTopLeftRadius: RADIUS.block,
    borderTopRightRadius: RADIUS.block,
    overflow: "hidden",
  },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, padding: SPACE.md },
  tile: { width: TILE, height: TILE, borderRadius: RADIUS.tile, overflow: "hidden" },
  words: { flex: 1, minWidth: 0 },
  held: { opacity: 0 },
  content: { ...StyleSheet.absoluteFill, justifyContent: "center" },
  gone: { fontStyle: "italic" },
  over: { textDecorationLine: "line-through" },
  below: { flexShrink: 1, minHeight: 0, flexDirection: "row", gap: SPACE.sm },
  facts: { flex: 1, minWidth: 0 },
  // The last fact goes when the title needs its place.
  cut: { overflow: "hidden" },
  lead: { fontWeight: FONT.semibold },
  progress: { marginVertical: (LINE - 4) / 2 },
  bar: { height: BAR, borderRadius: BAR / 2, marginVertical: (LINE - BAR) / 2 },
  step: { alignSelf: "flex-start" },
  join: { alignSelf: "flex-end" },
});
