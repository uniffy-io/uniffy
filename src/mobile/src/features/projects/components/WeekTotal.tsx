import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";
import { ProgressBar } from "@shared/components/ProgressBar";
import { formatMinutes } from "@features/projects/timeFormatting";

/** Hours of one week, against what the week asks for. */
export function WeekTotal({
  minutes,
  required,
  action,
  testID,
}: {
  minutes: number;
  required: number;
  /** A small button at the end, for what the person can do with these hours. */
  action?: React.ReactNode;
  testID?: string;
}) {
  const T = useTheme();
  return (
    <View style={styles.wrap}>
      <View style={styles.line}>
        <AppText variant="title2" testID={testID} style={styles.total}>
          {formatMinutes(minutes)}
          {required > 0 ? (
            <Text style={[styles.required, { color: T.textDim }]}>
              {` of ${formatMinutes(required)}`}
            </Text>
          ) : null}
        </AppText>
        {action}
      </View>
      {required > 0 ? <ProgressBar percent={(minutes / required) * 100} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: SPACE.sm, paddingHorizontal: GUTTER },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 36 },
  total: { flex: 1 },
  required: { fontSize: TYPE.body.fontSize, fontWeight: FONT.regular },
});
