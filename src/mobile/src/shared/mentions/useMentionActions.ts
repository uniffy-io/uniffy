import { useMemo } from "react";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { useScreenReader } from "@shared/hooks/useScreenReader";
import type { SpokenAction } from "@shared/lib/spokenActions";
import { urnTypeOf } from "@shared/lib/contentTypes";
import { hasCard } from "@shared/mentions/cardFacts";
import { mentionRoute } from "@shared/mentions/mentionFacts";
import { useMentionPlace } from "@shared/mentions/mentionLooks";
import { useMentionSheet } from "@shared/mentions/MentionSheet";
import { mentionStates, useLiveText } from "@shared/mentions/mentionStore";
import { mentionsIn } from "@shared/mentions/mentionText";
import type { TextMention } from "@shared/mentions/mentionText";
import { openRoute } from "@shared/navigation/openRoute";

const NONE: SpokenAction[] = [];

/**
 * Opens the mentions of a text and their sheets without a finger on them. A screen reader reads the
 * text as one element, or offers a mention in it only for a tap.
 */
export function useMentionActions(mentions: readonly TextMention[]): SpokenAction[] {
  const reading = useScreenReader();
  const source = reading ? mentions.map(({ urn, label }) => `[[[${label}|${urn}]]]`).join("") : "";
  const live = useLiveText(source);
  const openSheet = useMentionSheet();
  const leaveSheet = useLeaveSheet();
  const place = useMentionPlace();
  return useMemo(() => {
    if (!live) return NONE;
    return mentionsIn(live).flatMap(({ urn, label }) => {
      const state = mentionStates.get(urn);
      if (!urnTypeOf(urn) || state?.availability === "deleted") return [];
      const route = mentionRoute(urn, state);
      const spot = place && hasCard(urn) ? { place, look: "text" as const } : null;
      return [
        ...(route
          ? [{ label: `Open ${label}`, onPress: () => leaveSheet(() => openRoute(route)) }]
          : []),
        { label: `Details of ${label}`, onPress: () => openSheet({ urn, label, ...spot }) },
      ];
    });
  }, [live, openSheet, leaveSheet, place]);
}
