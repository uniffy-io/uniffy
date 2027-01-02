import React, { useEffect } from "react";
import { AccessibilityInfo, ScrollView } from "react-native";
import { StatusBar } from "expo-status-bar";
import { CloudSlash, WifiSlash } from "phosphor-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@core/providers/AuthContext";
import { getServerUrl } from "@core/config/serverUrl";
import { useSignOut } from "@features/auth/useSignOut";
import { StateMessage } from "@shared/components/EmptyState";
import { OFFLINE_TITLE } from "@shared/components/OfflineState";
import { Screen } from "@shared/components/Screen";
import { useOffline } from "@shared/hooks/useOffline";
import { usePending } from "@shared/hooks/usePending";
import { useTheme } from "@shared/hooks/useTheme";

/**
 * In place of the app while a stored session gets no answer. It goes away with the answer. Signing
 * out is the way to another server.
 */
export function ServerSilent({ onLeave }: { onLeave: (leaving: boolean) => void }) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const offline = useOffline();
  const { askServerAgain } = useAuth();
  const { signOut, signingOut } = useSignOut();
  const [ask, asking] = usePending(askServerAgain);

  const title = offline ? OFFLINE_TITLE : "The server does not answer";
  const text = offline
    ? "Uniffy opens when you are connected again."
    : `${getServerUrl().replace(/^https?:\/\//, "")} cannot be reached or has a problem. Uniffy opens once it answers.`;
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${title}. ${text}`);
  }, [title, text]);

  const leave = () => {
    onLeave(true);
    void signOut().then(onLeave, () => onLeave(false));
  };

  return (
    <Screen>
      <StatusBar style={T.isDark ? "light" : "dark"} />
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        <StateMessage
          icon={offline ? WifiSlash : CloudSlash}
          title={title}
          text={text}
          action={{ label: "Try again", onPress: ask, busy: asking }}
          secondaryAction={{ label: "Sign out", onPress: leave, busy: signingOut }}
          actionKind="secondary"
        />
      </ScrollView>
    </Screen>
  );
}
