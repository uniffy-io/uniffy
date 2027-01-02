import React from "react";
import { StyleSheet, View } from "react-native";
import { CaretLeft, CaretRight } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Chip } from "@shared/components/Chip";
import { ControlRow } from "@shared/components/ControlRow";
import { IconButton } from "@shared/components/IconButton";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

type PeriodStepperProps = {
  /** The days on screen, for example "Dec 28 to Jan 3". */
  label: string;
  /** What one step is, in the words of a screen reader. */
  unit: "week" | "period";
  onPrevious: () => void;
  onNext: () => void;
  /** Left out while the current period is on screen. */
  onToday?: () => void;
  disabled?: boolean;
  /** Start of the test ids: `week-previous`, `week-next`, `week-today`. */
  testID: string;
};

/** The row under a header that moves through weeks or timesheet periods. */
export function PeriodStepper({
  label,
  unit,
  onPrevious,
  onNext,
  onToday,
  disabled = false,
  testID,
}: PeriodStepperProps) {
  return (
    <ControlRow>
      <View style={styles.row}>
        <IconButton
          icon={CaretLeft}
          label={`Previous ${unit}`}
          onPress={onPrevious}
          disabled={disabled}
          style={styles.first}
          testID={`${testID}-previous`}
        />
        <AppText
          variant="headline"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={styles.label}
          accessibilityLiveRegion="polite"
        >
          {label}
        </AppText>
        <IconButton
          icon={CaretRight}
          label={`Next ${unit}`}
          onPress={onNext}
          disabled={disabled}
          testID={`${testID}-next`}
        />
        <View style={styles.space} />
        {onToday ? <Chip label="Today" onPress={onToday} testID={`${testID}-today`} /> : null}
      </View>
    </ControlRow>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  // Lines the arrow up with the margin.
  first: { marginLeft: -SPACE.md },
  // Wide enough for any range, so the arrows stay under the finger while the weeks go by.
  label: { minWidth: 136, flexShrink: 1, textAlign: "center" },
  space: { flex: 1 },
});
