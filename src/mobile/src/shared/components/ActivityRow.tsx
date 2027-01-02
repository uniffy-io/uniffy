import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { GUTTER, SPACE } from "@theme/tokens";
import { FONT } from "@theme/typography";

type ActivityRowProps = {
  person: { name: string; avatarUrl?: string | null } | undefined;
  /** In place of the name of the person, such as an agent that acted for them. */
  who?: string;
  /** What was done, starting with the verb. */
  text: string;
  detail?: string;
  time: string;
};

/** One line in the history of an event or a task. */
export function ActivityRow({ person, who, text, detail, time }: ActivityRowProps) {
  return (
    <View style={styles.row} accessible>
      <Avatar name={person?.name || "?"} avatarUrl={person?.avatarUrl ?? undefined} size={32} />
      <View style={styles.body}>
        <AppText variant="callout">
          <Text style={styles.who}>{who ?? (person?.name || "Someone")}</Text> {text}
        </AppText>
        {detail ? (
          <AppText variant="subhead" tone="secondary">
            {detail}
          </AppText>
        ) : null}
        <AppText variant="footnote" tone="secondary">
          {time}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingVertical: SPACE.sm,
  },
  body: { flex: 1, minWidth: 0, gap: 1 },
  who: { fontWeight: FONT.semibold },
});
