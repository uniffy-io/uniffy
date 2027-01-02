import React from "react";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { urnTypeOf } from "@shared/lib/contentTypes";
import type { UrnType } from "@shared/lib/contentTypes";
import { isBroadcastUrn } from "@shared/mentions/broadcastMentions";
import {
  isMentionOver,
  mentionFact,
  mentionName,
  mentionRoute,
} from "@shared/mentions/mentionFacts";
import { GLYPH_OF_TYPE } from "@shared/mentions/mentionGlyphs";
import type { MentionGlyph } from "@shared/mentions/mentionGlyphs";
import { hasCard } from "@shared/mentions/cardFacts";
import { useMentionPlace } from "@shared/mentions/mentionLooks";
import { useMentionSheet } from "@shared/mentions/MentionSheet";
import type { MentionState } from "@shared/mentions/mentionState";
import { useMentionState } from "@shared/mentions/mentionStore";
import { MentionToken, isPeopleTokenUrnType } from "@shared/mentions/MentionToken";
import { ReferenceChip } from "@shared/mentions/ReferenceChip";
import { useMentionClock } from "@shared/mentions/useMentionClock";
import { openRoute } from "@shared/navigation/openRoute";

type MentionProps = {
  urn: string;
  /** The name the text was stored with. */
  label: string;
};

/**
 * A mention inside a sentence, with the name, the state and the facts its item has now. It is
 * nested text, so it stands only inside of a `Text`.
 */
export const Mention = React.memo(function Mention({ urn, label }: MentionProps) {
  const type = urnTypeOf(urn);
  if (type) return <LiveMention type={type} urn={urn} label={label} />;
  if (isBroadcastUrn(urn)) return <MentionToken urn={urn} name={label} />;
  return <ReferenceChip name={label} />;
});

function glyphOf(type: UrnType, state: MentionState | undefined): MentionGlyph | undefined {
  if (state?.availability === "deleted") return "trash";
  if (state?.availability === "restricted") return "lock";
  if (state?.nodeType === "FOLDER") return "folder";
  return GLYPH_OF_TYPE[type as keyof typeof GLYPH_OF_TYPE];
}

function LiveMention({ type, urn, label }: MentionProps & { type: UrnType }) {
  const state = useMentionState(urn);
  const now = useMentionClock(urn, state);
  const openSheet = useMentionSheet();
  const leaveSheet = useLeaveSheet();
  const place = useMentionPlace();

  const name = mentionName(urn, label, state);
  const availability = state?.availability;
  if (availability === "deleted") {
    return <ReferenceChip glyph={glyphOf(type, state)} name={name} tone="gone" />;
  }

  const route = mentionRoute(urn, state);
  const spot = place && hasCard(urn) ? { place, look: "text" as const } : null;
  const showSheet = () => openSheet({ urn, label, ...spot });
  const press = {
    onPress: route ? () => leaveSheet(() => openRoute(route)) : showSheet,
    onLongPress: showSheet,
  };
  const quiet = availability === "restricted" || availability === "unavailable";
  if (isPeopleTokenUrnType(type)) {
    return <MentionToken urn={urn} name={name} quiet={quiet} {...press} />;
  }
  return (
    <ReferenceChip
      glyph={glyphOf(type, state)}
      name={name}
      fact={mentionFact(urn, state, now)}
      tone={quiet ? "quiet" : "live"}
      struck={isMentionOver(urn, state)}
      {...press}
    />
  );
}
