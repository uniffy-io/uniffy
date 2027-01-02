import React from "react";
import { MagnifyingGlass } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";

type NoMatchesProps = {
  /** What was searched for. */
  query?: string;
  /** Advice in place of the repeated query. */
  text?: string;
  action?: { label: string; onPress: () => void };
};

/** A search or a filter left nothing, while there is something without it. */
export function NoMatches({ query, text, action }: NoMatchesProps) {
  return (
    <EmptyState
      icon={MagnifyingGlass}
      title="No matches"
      text={text ?? (query ? `Nothing matches "${query}".` : "Try another word.")}
      action={action}
    />
  );
}
