import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Check } from "phosphor-react-native";
import { getDeviceTimeZone, useDateTimePrefs, type WeekStartDay } from "@core/datetimePrefs";
import { useThemeContext } from "@core/providers/ThemeContext";
import { setChatLayout, useChatLayout } from "@features/chat/chatPrefs";
import { ChatLayoutPicker } from "@features/you/components/ChatLayoutPicker";
import { TimeZoneSheet } from "@features/you/components/TimeZoneSheet";
import { timeZoneLabel } from "@features/you/timeZones";
import { AppText } from "@shared/components/AppText";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { hslToHex } from "@theme/colorUtils";
import { inkOn } from "@theme/contrast";
import { ACCENT_PRESETS, DEFAULT_ACCENT_HSL } from "@theme/theme";
import { GUTTER, SPACE } from "@theme/tokens";

const THEME_MODES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const;

const MENTION_DISPLAYS = [
  { value: "text", label: "Text" },
  { value: "card", label: "Card" },
] as const;

const WEEK_STARTS = [
  { value: "monday", label: "Monday" },
  { value: "saturday", label: "Saturday" },
  { value: "sunday", label: "Sunday" },
] as const;

const WEEK_START_BY_DAY = { 0: "sunday", 1: "monday", 6: "saturday" } as const satisfies Record<
  WeekStartDay,
  string
>;

const SWATCH_SIZE = 44;
const RING_WIDTH = 2;
const RING_GAP = 3;

export function AppearanceScreen() {
  const {
    themeMode,
    accentColorHsl,
    mentionDisplay,
    setThemeMode,
    setAccentColor,
    setMentionDisplay,
    setTimezonePref,
    setWeekStartPref,
  } = useThemeContext();
  const { preferredTimeZone, weekStartsOn } = useDateTimePrefs();
  const chatLayout = useChatLayout();
  const [zonesOpen, setZonesOpen] = useState(false);

  return (
    <Screen background="grouped" header={<ScreenHeader title="Appearance" />}>
      <ScreenScroll>
        <ListGroup title="Theme">
          <View style={styles.padded}>
            <SegmentedControl
              items={THEME_MODES}
              value={themeMode}
              onChange={setThemeMode}
              accessibilityLabel="Theme"
            />
          </View>
        </ListGroup>

        <ListGroup title="Accent color">
          <AccentPicker value={accentColorHsl ?? DEFAULT_ACCENT_HSL} onChange={setAccentColor} />
        </ListGroup>

        <View>
          <SectionHeader title="Chat layout" style={styles.header} />
          <ChatLayoutPicker value={chatLayout} onChange={setChatLayout} />
        </View>

        <ListGroup
          title="Mentions in text"
          footer="Card shows a mention that stands alone with its details. Inside of a sentence a mention stays text."
        >
          <View style={styles.padded}>
            <SegmentedControl
              items={MENTION_DISPLAYS}
              value={mentionDisplay}
              onChange={setMentionDisplay}
              accessibilityLabel="Mentions in text"
            />
          </View>
        </ListGroup>

        <ListGroup title="Date and time">
          <ListRow
            title="Time zone"
            value={preferredTimeZone ? timeZoneLabel(preferredTimeZone) : "Automatic"}
            accessibilityHint={
              preferredTimeZone ? undefined : `Now ${timeZoneLabel(getDeviceTimeZone())}`
            }
            chevron
            onPress={() => setZonesOpen(true)}
          />
          <View style={styles.padded}>
            <AppText>Week starts on</AppText>
            <SegmentedControl
              items={WEEK_STARTS}
              value={WEEK_START_BY_DAY[weekStartsOn]}
              onChange={setWeekStartPref}
              accessibilityLabel="Week starts on"
            />
          </View>
        </ListGroup>
      </ScreenScroll>

      <TimeZoneSheet
        visible={zonesOpen}
        zone={preferredTimeZone}
        onSelect={setTimezonePref}
        onClose={() => setZonesOpen(false)}
      />
    </Screen>
  );
}

function AccentPicker({ value, onChange }: { value: string; onChange: (hsl: string) => void }) {
  return (
    <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel="Accent color">
      {ACCENT_PRESETS.map((preset) => (
        <Swatch
          key={preset.name}
          name={preset.name}
          fill={hslToHex(preset.hsl)}
          selected={preset.hsl === value}
          onPress={() => onChange(preset.hsl)}
        />
      ))}
    </View>
  );
}

function Swatch({
  name,
  fill,
  selected,
  onPress,
}: {
  name: string;
  fill: string;
  selected: boolean;
  onPress: () => void;
}) {
  const T = useTheme();
  return (
    <Touch
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      style={styles.swatch}
    >
      <View style={[styles.ring, { borderColor: selected ? T.text : "transparent" }]}>
        <View style={[styles.color, { backgroundColor: fill }]}>
          {selected ? <Check size={20} color={inkOn(fill)} weight="bold" /> : null}
        </View>
      </View>
      <AppText
        variant="caption"
        weight="regular"
        tone={selected ? "primary" : "secondary"}
        numberOfLines={1}
      >
        {name}
      </AppText>
    </Touch>
  );
}

const styles = StyleSheet.create({
  padded: { padding: SPACE.lg, gap: SPACE.md },
  header: { marginHorizontal: GUTTER },
  swatches: { flexDirection: "row", flexWrap: "wrap", padding: SPACE.sm },
  swatch: { width: "25%", alignItems: "center", gap: SPACE.xs, paddingVertical: SPACE.sm },
  ring: {
    padding: RING_GAP,
    borderWidth: RING_WIDTH,
    borderRadius: SWATCH_SIZE,
  },
  color: {
    width: SWATCH_SIZE,
    height: SWATCH_SIZE,
    borderRadius: SWATCH_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
