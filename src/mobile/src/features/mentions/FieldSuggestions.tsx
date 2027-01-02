import React, { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MentionSuggestionsBar } from "@features/mentions/MentionSuggestionsBar";
import { useMentionSuggestions } from "@features/mentions/useMentionSuggestions";
import { takesMention } from "@shared/editor/inlineEdits";
import type { FieldSuggestionsProps } from "@shared/mentions/mentionSearch";

/** What an `@` in a text finds, between the text and the tools. */
export function FieldSuggestions({
  writing,
  roomBelow,
  onResize,
  ...field
}: FieldSuggestionsProps) {
  const { shown, selection } = field;
  const enabled = useMemo(
    () => writing && takesMention(shown, selection),
    [writing, shown, selection],
  );
  const { token, results, isLoading, failed, retry, pick } = useMentionSuggestions(field, {
    order: "relevance",
    enabled,
  });
  const isOpen = token !== null;
  useEffect(() => {
    if (!isOpen) onResize?.(0);
  }, [isOpen, onResize]);
  if (!isOpen) return null;
  return (
    <View
      onLayout={(e) => onResize?.(e.nativeEvent.layout.height)}
      style={[styles.place, { marginBottom: roomBelow }]}
    >
      <MentionSuggestionsBar
        results={results}
        isLoading={isLoading}
        failed={failed}
        onRetry={retry}
        onPick={pick}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // On a small screen the list gives way to the line that is written.
  place: { flexShrink: 1 },
});
