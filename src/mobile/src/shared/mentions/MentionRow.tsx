import React from "react";
import { ListRow } from "@shared/components/ListRow";
import { mentionDetails, mentionName, mentionRoute } from "@shared/mentions/mentionFacts";
import { mentionIcon } from "@shared/mentions/mentionIcon";
import { useMentionSheet } from "@shared/mentions/MentionSheet";
import type { MentionTarget } from "@shared/mentions/MentionSheet";
import { useMentionState } from "@shared/mentions/mentionStore";
import { useMentionClock } from "@shared/mentions/useMentionClock";
import { openRoute } from "@shared/navigation/openRoute";

/** A reference as a row of a list, with the name and the facts its item has now. */
export function MentionRow({ urn, label }: MentionTarget) {
  const state = useMentionState(urn);
  const now = useMentionClock(urn, state);
  const openSheet = useMentionSheet();
  const gone = state?.availability === "deleted";
  const closed = gone || state?.availability === "restricted";
  const route = mentionRoute(urn, state);
  const showSheet = () => openSheet({ urn, label });
  return (
    <ListRow
      icon={mentionIcon(urn, state)}
      title={mentionName(urn, label, state)}
      subtitle={mentionDetails(urn, state, now)
        .slice(0, closed ? 2 : 1)
        .join(", ")}
      muted={closed}
      chevron={!!route}
      onPress={gone ? undefined : route ? () => openRoute(route) : showSheet}
      onLongPress={gone ? undefined : showSheet}
      spokenActions={gone || !route ? undefined : [{ label: "Details", onPress: showSheet }]}
      accessibilityRole="link"
    />
  );
}
