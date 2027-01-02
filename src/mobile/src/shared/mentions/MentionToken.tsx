import React from "react";
import { Text } from "react-native";
import { useAuth } from "@core/providers/AuthContext";
import { useTheme } from "@shared/hooks/useTheme";
import { isBroadcastUrn } from "@shared/mentions/broadcastMentions";
import { FONT } from "@theme/typography";

const PEOPLE_TOKEN_URN_TYPES: ReadonlySet<string> = new Set(["USER", "AGENT", "TEAM"]);

export function isPeopleTokenUrnType(urnType: string | null): boolean {
  return urnType !== null && PEOPLE_TOKEN_URN_TYPES.has(urnType);
}

type MentionTokenProps = {
  urn: string;
  name: string;
  /** For somebody the reader cannot look up now. */
  quiet?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
};

/**
 * `@Name` of a person, agent or team inside a sentence, as nested text. Only a mention of the
 * reader has a fill, so it stands out while scrolling. Thin spaces stand in for its padding, which
 * nested text does not have on Android.
 */
export function MentionToken({ urn, name, quiet, onPress, onLongPress }: MentionTokenProps) {
  const T = useTheme();
  const { user } = useAuth();
  // A broadcast pings the viewer, so every reader gets the self-mention fill.
  const broadcast = isBroadcastUrn(urn);
  const forReader = broadcast || (!!user && urn === `urn:uniffy:content:USER:${user.id}`);
  const token = `@${name.replace(/^@+/, "")}`;
  return (
    <Text
      style={[
        { color: quiet ? T.textDim : T.accentText, fontWeight: FONT.medium },
        forReader && { backgroundColor: T.accentSoft },
      ]}
      onPress={onPress}
      onLongPress={onLongPress}
      suppressHighlighting
      accessibilityRole={onPress ? "link" : undefined}
    >
      {forReader ? `\u2009${token}\u2009` : token}
    </Text>
  );
}
