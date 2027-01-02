import React, { useCallback, useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { UsersThree } from "phosphor-react-native";
import { assetAuthHeaders, assetAuthStale, resolveAssetUrl } from "@core/auth/assetAuth";
import { refreshSession } from "@core/auth/refresh";
import { FONT } from "@theme/typography";
import { PresenceDot } from "@shared/presence/PresenceDot";
import { useTheme } from "@shared/hooks/useTheme";
import { softFill } from "@theme/contrast";
import { avatarGradient } from "@theme/avatarGradients";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return (parts[0]?.[0] ?? "?").toUpperCase();
}

type AvatarProps = {
  name: string;
  avatarUrl?: string;
  size?: number;
  /** Emoji fallback (agent avatars) - beats initials when there is no image. */
  emoji?: string;
  /** Presence status string ("online", "away", ...) - renders a corner dot. */
  presence?: string | null;
  /** Agents have darker colors than people. */
  isAgent?: boolean;
  /** People and agents are circles, a group of people or an organization is a rounded square. */
  shape?: "person" | "team" | "org";
};

export function Avatar({
  name,
  avatarUrl,
  size = 32,
  emoji,
  presence,
  isAgent = false,
  shape = "person",
}: AvatarProps) {
  const T = useTheme();
  // A dead avatar URL (deleted image, unrecoverable 401) falls through to
  // the emoji or the letters instead of leaving a blank square.
  const [imgFailed, setImgFailed] = useState(false);
  const fontSize = Math.round(size * 0.38);
  const borderRadius = shape === "person" ? size / 2 : size * 0.28;

  if (presence) {
    return (
      <View style={{ width: size, height: size }}>
        <Avatar
          name={name}
          avatarUrl={avatarUrl}
          size={size}
          emoji={emoji}
          isAgent={isAgent}
          shape={shape}
        />
        <PresenceDot status={presence} size={Math.max(10, Math.round(size * 0.3))} />
      </View>
    );
  }

  if (avatarUrl && !imgFailed) {
    return (
      <AvatarImage
        uri={resolveAssetUrl(avatarUrl)}
        size={size}
        borderRadius={borderRadius}
        onFail={() => setImgFailed(true)}
      />
    );
  }

  if (emoji) {
    return (
      <View
        style={[
          styles.container,
          {
            width: size,
            height: size,
            borderRadius,
            backgroundColor: isAgent ? T.accentSoft : T.surfaceHigh,
          },
        ]}
      >
        {/* An emoji has its own colors, but the slot also accepts a plain letter. */}
        <Text
          allowFontScaling={false}
          style={[styles.initials, { color: T.text, fontSize: size * 0.55, lineHeight: size }]}
        >
          {emoji}
        </Text>
      </View>
    );
  }

  if (shape === "team") {
    return (
      <View
        style={[
          styles.container,
          { width: size, height: size, borderRadius, backgroundColor: softFill(T.group, T) },
        ]}
      >
        <UsersThree size={Math.round(size * 0.55)} color={T.group} weight="fill" />
      </View>
    );
  }

  return (
    <LinearGradient
      colors={avatarGradient(name, isAgent)}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.container, { width: size, height: size, borderRadius }]}
    >
      <Text allowFontScaling={false} style={[styles.initials, { fontSize, lineHeight: size }]}>
        {getInitials(name)}
      </Text>
    </LinearGradient>
  );
}

function AvatarImage({
  uri,
  size,
  borderRadius,
  onFail,
}: {
  uri: string;
  size: number;
  borderRadius: number;
  onFail: () => void;
}) {
  const [bust, setBust] = useState(0);
  const retried = useRef(false);

  // One stale-auth retry per mount: refresh the tokens, then cache-bust so
  // expo-image re-fetches with the fresh Cookie header instead of the cached
  // 401. Anything else is a dead image; hand rendering back to the fallback.
  const handleError = useCallback(() => {
    if (!retried.current && assetAuthStale()) {
      retried.current = true;
      void refreshSession()
        .then((response) => {
          if (response) setBust((b) => b + 1);
          else onFail();
        })
        .catch(onFail);
      return;
    }
    onFail();
  }, [onFail]);

  const src = bust > 0 ? `${uri}${uri.includes("?") ? "&" : "?"}r=${bust}` : uri;

  return (
    <Image
      source={{ uri: src, headers: assetAuthHeaders() }}
      style={{ width: size, height: size, borderRadius }}
      cachePolicy="memory"
      transition={100}
      onError={handleError}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
  },
  initials: {
    color: "#fff",
    fontWeight: FONT.semibold,
    textAlignVertical: "center",
  },
});
