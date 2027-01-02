import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Clock, Keyboard } from "phosphor-react-native";
import { clockLabel, minutesToHHMM } from "@features/calendar/calendarLayout";
import { clockDigits, minutesOfTyped, typedClock } from "@features/calendar/clockInput";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { IconButton } from "@shared/components/IconButton";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useFills } from "@shared/components/surfaceLevel";
import { TextField } from "@shared/components/TextField";
import { Touch } from "@shared/components/Touch";
import { tickHaptic } from "@shared/navigation/hubHaptics";
import { withAlpha } from "@theme/colorUtils";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const ROW = perPlatform(TOUCH);
/** Rows above and below the one in the middle. */
const ROWS_AROUND = 2;
const WHEEL_HEIGHT = ROW * (ROWS_AROUND * 2 + 1);
const HALF_DAY = 12 * 60;
const MINUTE_STEP = 5;

type WheelItem = { label: string; value: number };

const HOURS: WheelItem[] = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((hour, value) => ({
  label: String(hour),
  value,
}));
const HALVES: { value: "AM" | "PM"; label: string }[] = [
  { value: "AM", label: "AM" },
  { value: "PM", label: "PM" },
];
const HALF_ITEMS: WheelItem[] = HALVES.map(({ label }, value) => ({ label, value }));

/** Steps of five, and the exact minute the time had when the wheel came up. */
function minuteItems(exact: number): WheelItem[] {
  const values = new Set([exact]);
  for (let minute = 0; minute < 60; minute += MINUTE_STEP) values.add(minute);
  return [...values]
    .sort((a, b) => a - b)
    .map((value) => ({ label: String(value).padStart(2, "0"), value }));
}

export function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/** A wheel for hour, minute and half of the day, and a field for who would rather type. */
export function TimePickerSheet({
  visible,
  onClose,
  value,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  /** "HH:MM" of a 24 hour clock */
  value: string;
  onPick: (value: string) => void;
}) {
  const [minutes, setMinutes] = useState(0);
  const [typing, setTyping] = useState(false);
  const [exactMinute, setExactMinute] = useState(0);
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      const stored = minutesOf(value);
      setMinutes(stored);
      setExactMinute(stored % 60);
      setTyping(false);
    }
  }

  const confirm = () => {
    onPick(minutesToHHMM(minutes));
    onClose();
  };
  const toggleTyping = () => {
    setExactMinute(minutes % 60);
    setTyping(!typing);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={clockLabel(minutes)} actions={[{ label: "Done", onPress: confirm }]} />
      {typing ? (
        <TypedTime minutes={minutes} onChange={setMinutes} onSubmit={confirm} />
      ) : (
        <TimeWheel minutes={minutes} exactMinute={exactMinute} onChange={setMinutes} />
      )}
      <IconButton
        icon={typing ? Clock : Keyboard}
        label={typing ? "Use the wheel" : "Type the time"}
        tone="secondary"
        onPress={toggleTyping}
        style={styles.toggle}
      />
    </BottomSheet>
  );
}

type TimeProps = { minutes: number; onChange: React.Dispatch<React.SetStateAction<number>> };

function TimeWheel({ minutes, exactMinute, onChange }: TimeProps & { exactMinute: number }) {
  const fills = useFills();
  const [items] = useState(() => minuteItems(exactMinute));
  const hour = Math.floor(minutes / 60);
  const fade = [fills.background, withAlpha(fills.background, 0)] as const;
  return (
    <View style={styles.wheel}>
      <View style={[styles.band, { backgroundColor: fills.control }]} />
      <Column
        label="Hour"
        items={HOURS}
        selected={hour % 12}
        // The columns can turn at the same time, so each one changes its own part only.
        onSelect={(next) =>
          onChange((now) => (now >= HALF_DAY ? HALF_DAY : 0) + next * 60 + (now % 60))
        }
      />
      <Column
        label="Minute"
        items={items}
        selected={minutes % 60}
        onSelect={(next) => onChange((now) => now - (now % 60) + next)}
      />
      <Column
        label="Half of the day"
        items={HALF_ITEMS}
        selected={hour < 12 ? 0 : 1}
        onSelect={(next) => onChange((now) => (now % HALF_DAY) + next * HALF_DAY)}
      />
      <LinearGradient pointerEvents="none" colors={fade} style={[styles.fade, styles.fadeTop]} />
      <LinearGradient
        pointerEvents="none"
        colors={[fade[1], fade[0]]}
        style={[styles.fade, styles.fadeBottom]}
      />
    </View>
  );
}

function Column({
  label,
  items,
  selected,
  onSelect,
}: {
  label: string;
  items: WheelItem[];
  selected: number;
  onSelect: (value: number) => void;
}) {
  const scroller = useRef<ScrollView>(null);
  const index = items.findIndex((item) => item.value === selected);
  const inTheMiddle = useRef(index);
  const [start] = useState({ x: 0, y: index * ROW });

  const turnTo = (row: number, animated = true) =>
    scroller.current?.scrollTo({
      y: Math.min(items.length - 1, Math.max(0, row)) * ROW,
      animated,
    });
  const follow = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const row = Math.round(nativeEvent.contentOffset.y / ROW);
    const next = Math.min(items.length - 1, Math.max(0, row));
    if (next === inTheMiddle.current) return;
    inTheMiddle.current = next;
    tickHaptic();
    onSelect(items[next].value);
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: items[index]?.label }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        turnTo(index + (nativeEvent.actionName === "increment" ? 1 : -1))
      }
      style={styles.column}
    >
      <ScrollView
        ref={scroller}
        contentOffset={start}
        // Android and the browser forget the offset they start with when they lay the rows out.
        onLayout={() => turnTo(index, false)}
        onScroll={follow}
        scrollEventThrottle={16}
        snapToInterval={ROW}
        decelerationRate="fast"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.rows}
      >
        {items.map((item, row) => {
          const chosen = item.value === selected;
          return (
            <Touch
              key={item.value}
              feedback="none"
              onPress={() => turnTo(row)}
              style={styles.row}
              testID={`time-${label}-${item.label}`}
            >
              <AppText
                variant="title3"
                weight={chosen ? "semibold" : "regular"}
                tone={chosen ? "primary" : "secondary"}
                maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
              >
                {item.label}
              </AppText>
            </Touch>
          );
        })}
      </ScrollView>
    </View>
  );
}

function TypedTime({ minutes, onChange, onSubmit }: TimeProps & { onSubmit: () => void }) {
  const [text, setText] = useState(() => clockDigits(minutes));
  const afternoon = minutes >= HALF_DAY;
  const type = (typed: string) => {
    const next = typedClock(typed);
    setText(next);
    onChange(minutesOfTyped(next, afternoon) ?? minutes);
  };
  return (
    <View style={styles.typed}>
      <TextField
        label="Time"
        value={text}
        onChangeText={type}
        onSubmitEditing={onSubmit}
        keyboardType="number-pad"
        returnKeyType="done"
        placeholder="4:30"
        maxLength={5}
        autoFocus
        selectTextOnFocus
      />
      <SegmentedControl
        items={HALVES}
        value={afternoon ? "PM" : "AM"}
        onChange={(half) => onChange((minutes % HALF_DAY) + (half === "PM" ? HALF_DAY : 0))}
        accessibilityLabel="Half of the day"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wheel: {
    flexDirection: "row",
    height: WHEEL_HEIGHT,
    marginHorizontal: GUTTER,
    marginTop: SPACE.xs,
  },
  band: {
    position: "absolute",
    left: 0,
    right: 0,
    top: ROW * ROWS_AROUND,
    height: ROW,
    borderRadius: perPlatform(RADIUS.field),
    borderCurve: "continuous",
  },
  column: { flex: 1 },
  rows: { paddingVertical: ROW * ROWS_AROUND },
  row: { height: ROW, alignItems: "center", justifyContent: "center" },
  fade: { position: "absolute", left: 0, right: 0, height: ROW * ROWS_AROUND },
  fadeTop: { top: 0 },
  fadeBottom: { bottom: 0 },
  typed: { gap: SPACE.lg, paddingHorizontal: GUTTER, paddingTop: SPACE.xs },
  toggle: { alignSelf: "center", marginTop: SPACE.sm },
});
