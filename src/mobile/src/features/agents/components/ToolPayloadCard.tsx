import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { SPACE } from "@theme/tokens";
import type { ReadablePayload } from "@features/agents/toolPayload";

/** What a tool was handed or handed back, as text in the pane of the tool. */
export function ToolPayloadCard({ title, payload }: { title: string; payload: ReadablePayload }) {
  if (payload.kind === "empty") return null;

  return (
    <View style={styles.payload}>
      <AppText variant="footnote" weight="semibold" tone="secondary">
        {title}
      </AppText>
      {payload.kind === "text" ? (
        <>
          <AppText variant="callout">{payload.text}</AppText>
          {payload.truncated ? <TrimmedNote /> : null}
        </>
      ) : (
        payload.fields.map((field) => (
          <View key={field.label} style={field.block ? undefined : styles.inlineField}>
            <AppText variant="callout" tone="secondary">
              {field.label}
            </AppText>
            <AppText variant="callout" style={field.block ? undefined : styles.inlineValue}>
              {field.value}
            </AppText>
            {field.truncated ? <TrimmedNote /> : null}
          </View>
        ))
      )}
    </View>
  );
}

function TrimmedNote() {
  return (
    <AppText variant="footnote" tone="secondary">
      Cut here. The web app shows all of it.
    </AppText>
  );
}

const styles = StyleSheet.create({
  payload: { gap: SPACE.xs },
  inlineField: { flexDirection: "row", gap: SPACE.sm },
  inlineValue: { flex: 1 },
});
