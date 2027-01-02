import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Info, PhoneCall, PhoneX, UserPlus } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { useLiveText } from "@shared/mentions/mentionStore";
import { referencesIn } from "@shared/mentions/pieces";
import { GUTTER, SPACE } from "@theme/tokens";
import { FONT } from "@theme/typography";
import { MESSAGE_AVATAR } from "@features/chat/messageMetrics";

type Part = { text: string } | { mention: string };

function parseParts(content: string): Part[] {
  const parts: Part[] = [];
  let last = 0;
  for (const { start, end, label } of referencesIn(content)) {
    if (start > last) parts.push({ text: content.slice(last, start) });
    parts.push({ mention: label });
    last = end;
  }
  if (last < content.length) parts.push({ text: content.slice(last) });
  return parts;
}

type EventKind = "call-start" | "call-end" | "join" | "generic";

const METADATA_KINDS: Record<string, EventKind> = {
  call_started: "call-start",
  call_ended: "call-end",
  member_joined: "join",
};

// Backend-stamped metadata.kind is authoritative; the wording fallback only
// covers messages that predate the metadata and must not grow new patterns.
function classify(content: string, metadata?: Record<string, string>): EventKind {
  const stamped = metadata?.["kind"];
  if (stamped && METADATA_KINDS[stamped]) return METADATA_KINDS[stamped];
  const t = content.toLowerCase();
  if (t.includes("started a call")) return "call-start";
  if (t.includes("ended the call") || t.includes("call ended")) return "call-end";
  if (t.includes("joined the channel")) return "join";
  return "generic";
}

const GLYPH: Record<EventKind, PhosphorIcon> = {
  "call-start": PhoneCall,
  "call-end": PhoneX,
  join: UserPlus,
  generic: Info,
};

// The backend joins its facts with " - ". Commas read as one sentence.
function sentence(text: string): string {
  return text.replace(/ - /g, ", ");
}

/**
 * Something that happened in the channel: a call, a new member. The backend writes the sentence
 * and marks people in it, nobody said it, so it has no avatar and stays quiet.
 */
export function SystemMessage({
  content,
  metadata,
  time,
  centered = false,
}: {
  content: string;
  metadata?: Record<string, string>;
  time?: string;
  /** Between bubbles there is no text column to stand in. */
  centered?: boolean;
}) {
  const T = useTheme();
  const Glyph = GLYPH[classify(content, metadata)];
  const named = useLiveText(content);
  return (
    <View style={[styles.row, centered && styles.centered]}>
      <View style={centered ? undefined : styles.glyph}>
        <Glyph size={16} color={T.textDim} />
      </View>
      <AppText
        variant="footnote"
        tone="secondary"
        style={centered ? styles.centeredText : styles.text}
      >
        {parseParts(named).map((part, i) =>
          "mention" in part ? (
            <Text key={i} style={{ color: T.text, fontWeight: FONT.semibold }}>
              {part.mention}
            </Text>
          ) : (
            sentence(part.text)
          ),
        )}
        {time ? `  ${time}` : ""}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.lg,
  },
  // As wide as the avatar of a message and as high as a line, so the text stands in its column.
  glyph: { width: MESSAGE_AVATAR, height: 18, alignItems: "center", justifyContent: "center" },
  text: { flex: 1 },
  centered: { justifyContent: "center", gap: SPACE.sm },
  centeredText: { flexShrink: 1 },
});
