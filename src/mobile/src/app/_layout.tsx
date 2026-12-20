import {
  Poppins_300Light,
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
  useFonts,
} from "@expo-google-fonts/poppins";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavigationThemeProvider,
  usePathname,
  useRouter,
  useSegments,
} from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect, useMemo, useRef } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { View, StyleSheet, BackHandler, ActivityIndicator, Platform } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as NavigationBar from "expo-navigation-bar";
import * as SystemUI from "expo-system-ui";
import { ErrorBoundary } from "@shared/components/ErrorBoundary";
import { queryClient } from "@core/api/queryClient";
import { installConnectivityHooks } from "@core/api/connectivity";
import { UniffyProvider, useUniffy } from "@core/providers/UniffyContext";
import { AuthProvider, useAuth } from "@core/providers/AuthContext";
import { usePresenceHeartbeat } from "@shared/presence/usePresence";
import { CallProvider, useCall } from "@features/calls/CallContext";
import { ThemeProvider } from "@core/providers/ThemeContext";
import { useTheme } from "@shared/hooks/useTheme";
import { BottomNav, bottomBarBlockHeight } from "@shared/components/BottomNav";
import { useUnreadNotificationCount } from "@features/notifications/useNotifications";
import { useNotificationStream } from "@features/notifications/useNotificationStream";
import { KeyboardSpacer } from "@shared/components/KeyboardSpacer";
import { AtOverlay } from "@features/mentions/AtOverlay";
import { CallIndicator } from "@features/calls/components/CallIndicator";
import { CallScreen } from "@features/calls/components/CallScreen";
import { PreJoinScreen } from "@features/calls/components/PreJoinScreen";
import { IncomingCallBanner } from "@features/calls/components/IncomingCallBanner";
import { CallEndedNotice } from "@features/calls/components/CallEndedNotice";
import { CallFeedback } from "@features/calls/components/CallFeedback";
import { CallRestorePrompt } from "@features/calls/components/CallRestorePrompt";
import { LoginSplash } from "@shared/components/LoginSplash";
import { BRAND } from "@theme/theme";
import { useRealtimeDrain } from "@shared/realtime/useRealtimeDrain";
import { takeAccountDeletionResume } from "@features/you/accountDeletionResume";

SplashScreen.preventAutoHideAsync();
installConnectivityHooks();

function AuthGate({ children }: { children: React.ReactNode }) {
  useRealtimeDrain();
  const { isAuthenticated, isRehydrating, organizationId, holdNavigation } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  // The organization the mounted screens were opened in; undefined until the first decision.
  const routedOrganizationId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (isRehydrating || holdNavigation) return;

    const currentSegment = segments[0] as string;
    const inAuth = currentSegment === "auth";
    const inSelectOrg = currentSegment === "select-org";
    // Creating an organization is the other way out of having none.
    const inCreateOrg = currentSegment === "create-organization";
    // An account that no organization lets in can still delete itself.
    // Read as plain strings: the generated route types differ between a checkout that has run
    // the bundler and one that has not.
    const [, secondSegment] = segments as readonly string[];
    const inDeleteAccount = currentSegment === "you" && secondSegment === "delete-account";
    const organizationChanged =
      routedOrganizationId.current !== undefined && routedOrganizationId.current !== organizationId;
    routedOrganizationId.current = organizationId;

    // A replace swaps only the top screen. Screens below it were opened in the previous session
    // or organization and must not stay reachable with back, nor reattach their content.
    const resetTo = (href: string) => {
      if (router.canDismiss()) router.dismissAll();
      router.replace(href as any);
    };

    if (!isAuthenticated) {
      if (!inAuth) {
        resetTo("/auth");
      }
    } else if (!organizationId) {
      if (!inSelectOrg && !inCreateOrg && !inDeleteAccount) {
        resetTo("/select-org");
      }
    } else {
      if (inAuth || inSelectOrg || organizationChanged) {
        resetTo("/");
        // The deletion flow switched organizations to choose a new owner there, so it reopens
        // on top of the new organization's home.
        if (organizationChanged && takeAccountDeletionResume(organizationId)) {
          router.push("/you/delete-account" as any);
        }
      }
    }
  }, [isAuthenticated, isRehydrating, organizationId, holdNavigation, segments, router]);

  if (isRehydrating) {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color="#ffffff" size="large" />
      </View>
    );
  }

  return <>{children}</>;
}

function AppBottomNav() {
  const unread = useUnreadNotificationCount().data ?? 0;
  return <BottomNav unreadCount={unread} />;
}

function RootLayoutNav() {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const { returnToAt, openAt, atOpen, closeAt } = useUniffy();
  const {
    isAuthenticated,
    organizationId,
    loginSplashVisible,
    setLoginSplashVisible,
    setHoldNavigation,
  } = useAuth();
  const pathname = usePathname();
  const prevPathnameRef = useRef(pathname);
  const {
    session: callSession,
    minimized: callMinimized,
    setMinimized,
    prejoinOpen,
    closePrejoin,
  } = useCall();

  usePresenceHeartbeat();
  useNotificationStream();

  const showAppChrome = isAuthenticated && !!organizationId;
  // The graph is a canvas with its own controls in the corners, and the
  // floating bar sits on top of them. A screen that owns the full surface says
  // so here rather than each one drawing around a bar it cannot see.
  const immersive = pathname === "/notes/graph";

  // Android runs edge-to-edge, so the system nav bar is transparent with
  // content drawn behind it and its color/style setters are unsupported and
  // may be absent on the installed build. Guard so a missing setter cannot
  // crash startup; only button contrast is adjustable when present.
  useEffect(() => {
    if (Platform.OS !== "android") return;
    // These setters are dropped from the module types under edge-to-edge but a
    // build may still expose them, so reach for them through an optional shape.
    const navBar = NavigationBar as {
      setButtonStyleAsync?: (style: "light" | "dark") => Promise<void>;
      setBackgroundColorAsync?: (color: string) => Promise<void>;
    };
    try {
      navBar.setButtonStyleAsync?.(T.isDark ? "light" : "dark")?.catch(() => {});
      navBar.setBackgroundColorAsync?.(T.isDark ? BRAND.midnight : BRAND.white)?.catch(() => {});
    } catch {
      // setter removed under edge-to-edge; leave the system default
    }
  }, [T.isDark]);

  // Expo Router paints the native stack container with its navigation theme
  // and falls back to the light one when the app provides none. On iOS that
  // container shows wherever a screen stops covering it, most visibly on a pop
  // with the keyboard up: the outgoing screen leaves as a snapshot at its
  // keyboard-shortened height while the keyboard slides away, and the band it
  // vacates is painted in the container color until the transition ends.
  // Handing the navigator the app theme makes that band the page color. The
  // object is a context value: a fresh one per render would re-render every
  // screen in the stack on each route or call-state change up here.
  const navigationTheme = useMemo(
    () => ({
      ...(T.isDark ? DarkTheme : DefaultTheme),
      colors: {
        primary: T.accent,
        background: T.pageBg,
        card: T.surface,
        text: T.text,
        border: T.border,
        notification: T.red,
      },
    }),
    [T],
  );

  // The root native view under the React tree defaults to white on iOS, so a
  // transition gap that reaches it flashes white on the dark theme.
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(T.pageBg).catch(() => {});
  }, [T.pageBg]);

  const callExpanded =
    !callMinimized &&
    (callSession.status === "connecting" ||
      callSession.status === "connected" ||
      callSession.status === "reconnecting");
  const showBar = showAppChrome && !callExpanded && !prejoinOpen && !immersive;

  // Hardware back button: minimize the call overlay, close the pre-join, or
  // close the @ overlay before letting navigation handle it.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (callExpanded) {
        setMinimized(true);
        return true;
      }
      if (prejoinOpen) {
        closePrejoin();
        return true;
      }
      if (atOpen) {
        closeAt();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [atOpen, closeAt, callExpanded, setMinimized, prejoinOpen, closePrejoin]);

  useEffect(() => {
    const prevDepth = prevPathnameRef.current.split("/").filter(Boolean).length;
    const currDepth = pathname.split("/").filter(Boolean).length;
    prevPathnameRef.current = pathname;
    if (currDepth < prevDepth && returnToAt) {
      openAt();
    }
  }, [pathname, returnToAt, openAt]);

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <View style={[styles.root, { backgroundColor: T.pageBg }]}>
        <StatusBar style={T.isDark ? "light" : "dark"} />
        {/* The negative margin slides the router content under the flow-laid
          bar so its glass has real content to refract; screens inset their
          scrollables (BOTTOM_NAV_HEIGHT + insets.bottom, or
          bottomBarBlockHeight for exact flushness) to clear the bar. While a
          call is expanded, or a pre-join is open, the CallScreen or PreJoinScreen
          flow child replaces this wrapper (display none keeps navigation state
          mounted); RTCView cannot render in a modal and absolute overlays
          flow-collapse on iOS 26 Fabric. */}
        <View
          style={[
            styles.content,
            showAppChrome && !immersive && { marginBottom: -bottomBarBlockHeight(insets.bottom) },
            (callExpanded || prejoinOpen) && styles.contentHidden,
          ]}
        >
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: showAppChrome ? T.pageBg : "transparent" },
            }}
          >
            <Stack.Screen name="auth" options={{ headerShown: false, animation: "fade" }} />
            <Stack.Screen
              name="accept-invite"
              options={{ headerShown: false, animation: "fade" }}
            />
            <Stack.Screen name="enroll-mfa" options={{ headerShown: false, animation: "fade" }} />
            <Stack.Screen name="select-org" options={{ headerShown: false, animation: "fade" }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="notes/index" />
            <Stack.Screen name="notes/[id]" />
            <Stack.Screen name="notes/edit" />
            <Stack.Screen name="notes/trash" />
            <Stack.Screen name="files/index" />
            <Stack.Screen name="files/[id]" />
            <Stack.Screen name="files/trash" />
            <Stack.Screen name="chat/index" />
            <Stack.Screen name="chat/[id]" />
            <Stack.Screen name="chat/create" />
            <Stack.Screen name="calendar/index" />
            <Stack.Screen name="calendar/[id]" />
            <Stack.Screen name="projects/index" />
            <Stack.Screen name="projects/[id]" />
            <Stack.Screen name="projects/task/[id]" />
            <Stack.Screen name="search/index" />
            <Stack.Screen name="library/index" />
            <Stack.Screen name="library/tags/index" />
            <Stack.Screen name="library/tags/[id]" />
            <Stack.Screen name="bookmarks/index" />
            <Stack.Screen name="tags/index" />
            <Stack.Screen name="tags/[id]" />
            <Stack.Screen name="notifications/index" />
            <Stack.Screen name="you/index" />
            <Stack.Screen name="you/sessions" />
            <Stack.Screen name="you/appearance" />
            <Stack.Screen name="you/notifications" />
            <Stack.Screen name="you/security" />
            <Stack.Screen name="you/organization" />
            <Stack.Screen name="you/delete-account" />
            <Stack.Screen name="create-organization" />
          </Stack>
        </View>
        {/* The bar is a flow child on purpose: iOS 26 Fabric keeps absolutely
          positioned shell overlays in flow layout (they steal Stack height),
          so the bar IS the reserved space. The spacer after it lifts the bar
          above the keyboard. Overlay stacking comes from sibling order, not
          zIndex - zIndex on a fully inset-positioned sibling triggers the
          same flow-layout bug. */}
        {showAppChrome && prejoinOpen && <PreJoinScreen />}
        {showAppChrome && callExpanded && <CallScreen />}
        {showAppChrome && !callExpanded && <CallIndicator />}
        {showBar && <AppBottomNav />}
        {showBar && <KeyboardSpacer />}
        {showAppChrome && <AtOverlay />}
        {showAppChrome && <IncomingCallBanner />}
        {showAppChrome && <CallEndedNotice />}
        {showAppChrome && <CallFeedback />}
        {showAppChrome && <CallRestorePrompt />}
        {loginSplashVisible && (
          <LoginSplash
            onReveal={() => setHoldNavigation(false)}
            onFinished={() => setLoginSplashVisible(false)}
          />
        )}
      </View>
    </NavigationThemeProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Poppins_300Light,
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <CallProvider>
                  <ThemeProvider>
                    <UniffyProvider>
                      <AuthGate>
                        <RootLayoutNav />
                      </AuthGate>
                    </UniffyProvider>
                  </ThemeProvider>
                </CallProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flex: 1 },
  contentHidden: { display: "none" },
  loadingScreen: {
    flex: 1,
    backgroundColor: BRAND.midnight,
    alignItems: "center",
    justifyContent: "center",
  },
});
