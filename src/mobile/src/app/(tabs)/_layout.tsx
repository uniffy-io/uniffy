import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Tabs } from "expo-router/js-tabs";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUnreadCounts } from "@features/chat/useChat";
import { useUnreadNotificationCount } from "@features/notifications/useNotifications";
import { useTheme } from "@shared/hooks/useTheme";
import { useStoreValue } from "@shared/lib/valueStore";
import { BarInsetContext, barBlockHeight, wheelOpen } from "@shared/navigation/barInsets";
import { HubBar } from "@shared/navigation/HubBar";
import { FIRST_SCREENS } from "@shared/navigation/tabRoutes";
import { useRefreshOnReturn } from "@shared/navigation/useRefreshOnReturn";

function AppBar(props: BottomTabBarProps) {
  const unread = useUnreadNotificationCount().data ?? 0;
  const chat = useUnreadCounts().data;
  const domainBadges = useMemo(
    () => ({ chat: Object.values(chat ?? {}).reduce((sum, channel) => sum + channel.unread, 0) }),
    [chat],
  );
  useRefreshOnReturn(props.state.routes[props.state.index].key);
  return <HubBar {...props} unread={unread} domainBadges={domainBadges} />;
}

/** Hides the page from a screen reader while the domain wheel lies over it. */
function PageBehindWheel({ children }: { children: React.ReactElement }) {
  const covered = useStoreValue(wheelOpen);
  return (
    // Without a native view of its own the page would move into one as soon as it is hidden.
    <View style={styles.page} collapsable={false} aria-hidden={covered}>
      {children}
    </View>
  );
}

const renderPage = ({ children }: { children: React.ReactElement }) => (
  <PageBehindWheel>{children}</PageBehindWheel>
);
const renderBar = (props: BottomTabBarProps) => <AppBar {...props} />;

export default function TabsLayout() {
  const T = useTheme();
  const { bottom } = useSafeAreaInsets();

  return (
    <BarInsetContext.Provider value={barBlockHeight(bottom)}>
      <Tabs
        tabBar={renderBar}
        screenLayout={renderPage}
        screenOptions={{
          headerShown: false,
          animation: "none",
          sceneStyle: { backgroundColor: T.pageBg },
        }}
      >
        {Object.keys(FIRST_SCREENS).map((tab) => (
          <Tabs.Screen key={tab} name={tab} />
        ))}
      </Tabs>
    </BarInsetContext.Provider>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 } });
