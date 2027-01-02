import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { ListGroup } from "@shared/components/ListGroup";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import {
  activityDescription,
  activityRuns,
  activityTime,
  missesPart,
  shortDuration,
} from "@features/calls/activityPresentation";
import type { CallHistoryPerson } from "@features/calls/historySerializer";

const LANE_HEIGHT = 20;

type Selection = { userId: string; index: number };

export function CallActivity({ people }: { people: CallHistoryPerson[] }) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const attendees = people.filter((person) => person.presentSeconds > 0);
  const duration = Math.max(1, ...people.map((person) => person.activityDurationSeconds));
  const captured = attendees.some((person) => person.observedSeconds > 0);
  const person = attendees.find((item) => item.userId === selected?.userId);
  const bucket = person?.activity[Math.min(selected?.index ?? 0, person.activity.length - 1)];

  return (
    <ListGroup
      title="Talk time"
      footer={
        captured
          ? "Estimated. Gaps are missing data, not silence. No audio is recorded."
          : "No audio is recorded."
      }
    >
      <View style={styles.body}>
        {captured ? (
          <>
            <Legend />
            <View>
              <View style={styles.axis}>
                {[0, duration / 2, duration].map((seconds) => (
                  <AppText key={seconds} variant="caption" tone="secondary">
                    {activityTime(seconds)}
                  </AppText>
                ))}
              </View>
              {attendees.map((item) => (
                <Lane
                  key={item.userId}
                  person={item}
                  duration={duration}
                  selected={selected?.userId === item.userId ? selected.index : null}
                  onSelect={(index) => setSelected({ userId: item.userId, index })}
                />
              ))}
            </View>
            <AppText
              variant="footnote"
              tone="secondary"
              accessibilityLiveRegion="polite"
              style={styles.detail}
            >
              {person && bucket
                ? `${person.name}: ${activityDescription(bucket, person.activityResolutionSeconds, duration)}`
                : "Tap a line to see what happened there."}
            </AppText>
          </>
        ) : (
          <AppText variant="callout" tone="secondary">
            Nothing was captured in this call.
          </AppText>
        )}
      </View>
    </ListGroup>
  );
}

/** Each key is a small piece of a timeline, so it reads exactly as it draws below. */
function Legend() {
  const T = useTheme();
  const fills = useFills();
  const keys = [
    { label: "Speaking", mark: <View style={[styles.spoken, { backgroundColor: T.textDim }]} /> },
    { label: "Quiet", mark: <View style={[styles.quiet, { backgroundColor: T.textDim }]} /> },
    { label: "No data", mark: <View style={[styles.unknown, { borderColor: T.textDim }]} /> },
  ];
  return (
    <View style={styles.legend}>
      {keys.map(({ label, mark }) => (
        <View key={label} style={styles.key}>
          <View style={[styles.swatch, { backgroundColor: fills.group }]}>{mark}</View>
          <AppText variant="footnote" tone="secondary">
            {label}
          </AppText>
        </View>
      ))}
    </View>
  );
}

function Lane({
  person,
  duration,
  selected,
  onSelect,
}: {
  person: CallHistoryPerson;
  duration: number;
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const T = useTheme();
  const fills = useFills();
  const [width, setWidth] = useState(1);
  const { activity, activityResolutionSeconds: resolution } = person;
  const last = activity.length - 1;
  const index = Math.min(selected ?? 0, last);
  const select = (next: number) => onSelect(Math.max(0, Math.min(last, next)));
  const marked = selected === null ? undefined : activity[index];

  return (
    <View>
      <View style={styles.name}>
        <Avatar name={person.name} avatarUrl={person.avatarUrl ?? undefined} size={24} />
        <AppText variant="subhead" numberOfLines={1} style={styles.nameText}>
          {person.name}
        </AppText>
        <AppText variant="footnote" tone="secondary">
          {person.observedSeconds ? shortDuration(person.speakingSeconds) : "No data"}
        </AppText>
      </View>
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel={`${person.name} speaking timeline`}
        accessibilityValue={{
          min: 0,
          max: last,
          now: index,
          text: activityDescription(activity[index], resolution, duration),
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) =>
          select(index + (event.nativeEvent.actionName === "increment" ? 1 : -1))
        }
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onPress={({ nativeEvent: { locationX } }) => {
          // A press that a screen reader makes has no place.
          if (!Number.isFinite(locationX)) return;
          select(Math.floor(((locationX / width) * duration) / resolution));
        }}
        style={styles.timeline}
      >
        {activityRuns(activity, resolution, duration).map((part) => (
          <View
            key={part.offsetSeconds}
            pointerEvents="none"
            style={[
              styles.bin,
              { flex: part.durationSeconds },
              part.presentSeconds > 0 && { backgroundColor: fills.group },
            ]}
          >
            {part.observedSeconds < part.presentSeconds ? (
              <View style={[styles.unknown, { borderColor: T.textDim }]} />
            ) : null}
            {part.observedSeconds > 0 ? (
              <View style={[styles.quiet, { backgroundColor: T.textDim }]} />
            ) : null}
            {part.speakingSeconds > 0 ? (
              <View
                style={{
                  width: "100%",
                  height: `${Math.max(25, (part.speakingSeconds / resolution) * 100)}%`,
                  backgroundColor: marked ? T.accent : T.textDim,
                }}
              />
            ) : null}
          </View>
        ))}
        {marked ? (
          <View
            pointerEvents="none"
            style={[
              styles.marker,
              {
                backgroundColor: T.text,
                left: `${((marked.offsetSeconds + Math.min(resolution, duration - marked.offsetSeconds) / 2) / duration) * 100}%`,
              },
            ]}
          />
        ) : null}
      </Pressable>
      {person.observedSeconds > 0 && missesPart(person.observedSeconds, person.presentSeconds) ? (
        <AppText variant="footnote" tone="secondary">
          Part of the call is missing
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: SPACE.lg, gap: SPACE.lg },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: SPACE.lg, rowGap: SPACE.xs },
  key: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: {
    width: 16,
    height: 10,
    borderRadius: 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  axis: { flexDirection: "row", justifyContent: "space-between", marginBottom: SPACE.sm },
  name: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  nameText: { flex: 1 },
  timeline: { height: 44, flexDirection: "row", alignItems: "center" },
  bin: { height: LANE_HEIGHT, alignItems: "center", justifyContent: "center" },
  spoken: { width: "100%", height: "100%" },
  quiet: { position: "absolute", height: 3, width: "100%", opacity: 0.5 },
  unknown: {
    position: "absolute",
    width: "100%",
    borderTopWidth: 1,
    borderStyle: "dotted",
    opacity: 0.5,
  },
  marker: { position: "absolute", width: 1, top: 3, bottom: 3 },
  // Two lines, so the text under the lanes does not move the page.
  detail: { minHeight: 36 },
});
