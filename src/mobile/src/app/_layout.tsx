import { QueryClientProvider } from "@tanstack/react-query";
import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavigationThemeProvider,
  useNavigationContainerRef,
  usePathname,
  useRouter,
  useSegments,
} from "expo-router";
import type { Href } from "expo-router";
import { CommonActions, getFocusedRouteNameFromRoute } from "expo-router/react-navigation";
import * as SplashScreen from "expo-splash-screen";
import { loadAsync as loadFont } from "expo-font";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { View, StyleSheet, BackHandler, ActivityIndicator, Platform } from "react-native";
import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import * as SystemUI from "expo-system-ui";
import { ErrorBoundary } from "@shared/components/ErrorBoundary";
import { queryClient } from "@core/api/queryClient";
import { installConnectivityHooks } from "@core/api/connectivity";
import { UniffyProvider } from "@core/providers/UniffyContext";
import { AuthProvider, ScreensAuthProvider, useAuth } from "@core/providers/AuthContext";
import { getServerUrl } from "@core/config/serverUrl";
import { usePresenceHeartbeat } from "@shared/presence/usePresence";
import { ServerSilent } from "@features/auth/components/ServerSilent";
import { CallProvider, useCall } from "@features/calls/CallContext";
import { ThemeProvider } from "@core/providers/ThemeContext";
import { useTheme } from "@shared/hooks/useTheme";
import { useNotificationStream } from "@features/notifications/useNotificationStream";
import { MENTION_SEARCH } from "@features/mentions/mentionSearch";
import { ReferencePicker } from "@features/mentions/ReferencePicker";
import { useRememberOpened } from "@features/search/recentItems";
import { CallIndicator, callStripHeight } from "@features/calls/components/CallIndicator";
import { CallScreen } from "@features/calls/components/CallScreen";
import { PreJoinScreen } from "@features/calls/components/PreJoinScreen";
import { IncomingCallBanner } from "@features/calls/components/IncomingCallBanner";
import { CallEndedNotice } from "@features/calls/components/CallEndedNotice";
import { CallFeedback } from "@features/calls/components/CallFeedback";
import { CallRestorePrompt } from "@features/calls/components/CallRestorePrompt";
import { alertFailure } from "@shared/lib/alertFailure";
import { HUB_DOMAINS } from "@shared/navigation/domains";
import { CallStripHeightContext } from "@shared/navigation/keyboardOffset";
import { bindNavigation } from "@shared/navigation/openRoute";
import { BARE_SCREENS, TASK_SCREENS } from "@shared/navigation/rootScreens";
import { headerOptions } from "@shared/navigation/screenOptions";
import { inOwnTab } from "@shared/navigation/tabRoutes";
import { opensAfterSignIn, routeBehindSignIn } from "@shared/navigation/wantedRoute";
import type { WantedRoute } from "@shared/navigation/wantedRoute";
import { WindowInsetsContext } from "@shared/navigation/windowInsets";
import { LoginSplash } from "@shared/components/LoginSplash";
import { WORDMARK_FONT_SOURCE } from "@shared/components/Wordmark";
import { loadContentIconFont } from "@shared/mentions/contentIconFont";
import { MentionSearchContext } from "@shared/mentions/mentionSearch";
import { MentionSheetScope } from "@shared/mentions/MentionSheet";
import { BRAND } from "@theme/theme";
import { useRealtimeDrain } from "@shared/realtime/useRealtimeDrain";
import { takeAccountDeletionResume } from "@features/you/accountDeletionResume";

SplashScreen.preventAutoHideAsync();
// The word mark is on the first screen a signed out person sees. Nothing waits for it.
loadFont(WORDMARK_FONT_SOURCE).catch(() => {});
loadContentIconFont();
installConnectivityHooks();

function AuthGate({ children }: { children: React.ReactNode }) {
  useRealtimeDrain();
  const auth = useAuth();
  const { isAuthenticated, isRehydrating, serverSilent, organizationId, holdNavigation } = auth;
  const userId = auth.user?.id ?? null;
  const segments = useSegments();
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  useEffect(() => bindNavigation(navigation), [navigation]);
  // The session the mounted screens were opened in; null until the first decision.
  const routed = useRef<{
    signedIn: boolean;
    userId: string | null;
    organizationId: string | null;
  } | null>(null);
  // Kept in memory only, since a path can name content.
  const wanted = useRef<WantedRoute | null>(null);
  // Signed out before the server said who it is. The start link was for that person.
  const leftSilentServer = useRef(false);

  // A screen belongs to the person and the organization it was opened in. Until the reset below takes
  // the screens away they see those, or each of them would ask the next one for its content.
  const [screensOf, setScreensOf] = useState({ userId, organizationId });
  const switching =
    !!screensOf.organizationId &&
    !!organizationId &&
    (screensOf.organizationId !== organizationId || screensOf.userId !== userId);
  const [screensAuth, setScreensAuth] = useState(auth);
  if (!switching && screensAuth !== auth) setScreensAuth(auth);

  useEffect(() => {
    // A held navigation waits for a session to begin. The screens of an ended one go at once.
    const sessionEnded = !!routed.current?.signedIn && !isAuthenticated;
    if (isRehydrating || (holdNavigation && !sessionEnded)) return;

    // The segments are read as plain strings: the generated route types differ between a checkout
    // that has run the bundler and one that has not. A phone gets its start link late, so they are
    // still empty in the first run, while the navigator already knows the route.
    const [currentSegment, secondSegment] = segments.length
      ? (segments as readonly string[])
      : ((navigation.getCurrentRoute() as { name: string } | undefined)?.name ?? "").split("/");
    const inAuth = currentSegment === "auth";
    // An invitation is read and accepted before there is an account.
    const inAcceptInvite = currentSegment === "accept-invite";
    const inSelectOrg = currentSegment === "select-org";
    // Creating an organization is the other way out of having none.
    const inCreateOrg = currentSegment === "create-organization";
    // An account that no organization lets in can still delete itself.
    const inDeleteAccount = currentSegment === "you" && secondSegment === "delete-account";
    const previous = routed.current;
    routed.current = { signedIn: isAuthenticated, userId, organizationId };
    setScreensOf((of) =>
      of.userId === userId && of.organizationId === organizationId
        ? of
        : { userId, organizationId },
    );
    const sessionBegan =
      !!previous && isAuthenticated && (!previous.signedIn || previous.userId !== userId);
    const organizationChanged = !!previous && previous.organizationId !== organizationId;

    // The whole stack is built again under new keys. Every open screen, each tab included, was
    // opened in the previous session or organization and must not stay mounted.
    const resetTo = (root: "(tabs)" | "auth" | "accept-invite" | "select-org", params?: object) => {
      if (navigation.isReady()) {
        navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: root, params }] }));
      } else {
        router.replace(root === "(tabs)" ? "/" : `/${root}`);
      }
    };

    if (!isAuthenticated) {
      if (sessionEnded) {
        wanted.current = null;
        // Whoever signs out to accept an invitation goes on with it.
        const open = navigation.getCurrentRoute() as { params?: object } | undefined;
        if (inAcceptInvite) resetTo("accept-invite", open?.params);
        else resetTo("auth");
      } else if (!inAuth && !inAcceptInvite) {
        const path = leftSilentServer.current ? null : routeBehindSignIn(navigation.getRootState());
        leftSilentServer.current = false;
        if (path) wanted.current = { path, server: getServerUrl() };
        resetTo("auth");
      }
    } else if (!organizationId) {
      if (!inSelectOrg && !inCreateOrg && !inDeleteAccount) {
        resetTo("select-org");
      }
    } else {
      if (inAuth || inSelectOrg || sessionBegan || organizationChanged) {
        resetTo("(tabs)");
        const asked = wanted.current;
        wanted.current = null;
        const entry = { server: getServerUrl(), signedInOn: currentSegment };
        // The tabs are the whole stack now, whether they have drawn yet or not.
        if (asked && opensAfterSignIn(asked, entry)) {
          router.navigate(inOwnTab(asked.path) as Href, { withAnchor: true });
        }
        // The deletion flow switched organizations to choose a new owner there, so it reopens
        // on top of the new organization's home.
        if (organizationChanged && takeAccountDeletionResume(organizationId)) {
          router.push("/you/delete-account" as any);
        }
      }
    }
  }, [
    isAuthenticated,
    isRehydrating,
    userId,
    organizationId,
    holdNavigation,
    segments,
    router,
    navigation,
  ]);

  if (isRehydrating) {
    if (serverSilent)
      return (
        <ServerSilent
          onLeave={(leaving) => {
            leftSilentServer.current = leaving;
          }}
        />
      );
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color="#ffffff" size="large" />
      </View>
    );
  }

  return (
    <ScreensAuthProvider value={switching ? screensAuth : auth}>{children}</ScreensAuthProvider>
  );
}

function RootLayoutNav() {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const {
    isAuthenticated,
    organizationId,
    loginSplashVisible,
    setLoginSplashVisible,
    setHoldNavigation,
  } = useAuth();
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
        // Bar buttons take this color, and header icons are neutral.
        primary: T.text,
        background: T.pageBg,
        card: T.surface,
        text: T.text,
        border: T.border,
        notification: T.badge,
      },
    }),
    [T],
  );

  // The root native view under the React tree defaults to white on iOS, so a
  // transition gap that reaches it flashes white on the dark theme.
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(T.pageBg).catch(() => {});
  }, [T.pageBg]);

  const callActive =
    callSession.status === "connecting" ||
    callSession.status === "connected" ||
    callSession.status === "reconnecting";
  const callExpanded = callActive && !callMinimized;
  const callStrip =
    showAppChrome && callActive && callMinimized ? callStripHeight(insets.bottom) : 0;

  // Android back minimizes the call or closes the pre-join before it reaches the navigator.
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
      return false;
    });
    return () => subscription.remove();
  }, [callExpanded, setMinimized, prejoinOpen, closePrejoin]);

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <View style={[styles.root, { backgroundColor: T.pageBg }]}>
        <MentionSheetScope>
          <StatusBar style={T.isDark ? "light" : "dark"} />
          {/* `hidden` is set while there is a window. The library would set it when the app closes, and fail. */}
          <NavigationBar style={T.isDark ? "light" : "dark"} hidden={false} />
          <CallStripHeightContext.Provider value={callStrip}>
            <WindowInsetsContext.Provider value={insets}>
              {/* The call screens take the place of the navigator, since video cannot draw inside of a
                Modal. Hidden and not unmounted, it keeps its screens for the way back. */}
              <View
                // Hiding would otherwise move the whole navigator into a new native view.
                collapsable={false}
                style={[styles.content, (callExpanded || prejoinOpen) && styles.contentHidden]}
              >
                {/* Measures its own frame, so with the call strip below it the bottom inset is 0. */}
                <SafeAreaProvider>
                  <Stack
                    screenOptions={{
                      ...headerOptions({ isDark: T.isDark }),
                      title: "",
                      contentStyle: { backgroundColor: showAppChrome ? T.pageBg : "transparent" },
                    }}
                  >
                    <Stack.Screen
                      name="(tabs)"
                      options={({ route }) => ({ headerShown: false, title: tabTitle(route) })}
                    />
                    {BARE_SCREENS.map((name) => (
                      <Stack.Screen
                        key={name}
                        name={name}
                        options={{ headerShown: false, animation: "fade" }}
                      />
                    ))}
                    {Object.entries(TASK_SCREENS).map(([name, title]) => (
                      <Stack.Screen
                        key={name}
                        name={name}
                        options={{ title, animation: "slide_from_bottom" }}
                      />
                    ))}
                    <Stack.Screen name="+not-found" options={{ title: "Not found" }} />
                  </Stack>
                </SafeAreaProvider>
              </View>
            </WindowInsetsContext.Provider>
          </CallStripHeightContext.Provider>
          {showAppChrome && prejoinOpen && <PreJoinScreen />}
          {showAppChrome && callExpanded && <CallScreen />}
          {showAppChrome && !callExpanded && <CallIndicator />}
          {showAppChrome && <OpenedItems />}
          {showAppChrome && <ReferencePicker />}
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
        </MentionSheetScope>
      </View>
    </NavigationThemeProvider>
  );
}

/** A component of its own, so a new path does not render the whole layout. */
function OpenedItems() {
  useRememberOpened(usePathname());
  return null;
}

/** The tabs have no header. Their name stands in the back menu of a form above them. */
function tabTitle(route: Parameters<typeof getFocusedRouteNameFromRoute>[0]): string {
  const tab = getFocusedRouteNameFromRoute(route);
  return HUB_DOMAINS.find((domain) => domain.tab === tab)?.label ?? "Home";
}

const tellSettingNotSaved = alertFailure(
  "Could not save the setting",
  "It stays on this phone until the app starts again.",
);

export default function RootLayout() {
  useEffect(() => {
    SplashScreen.hideAsync();
  }, []);

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <CallProvider>
                  <ThemeProvider onSaveFailed={tellSettingNotSaved}>
                    <UniffyProvider>
                      <MentionSearchContext.Provider value={MENTION_SEARCH}>
                        <AuthGate>
                          <RootLayoutNav />
                        </AuthGate>
                      </MentionSearchContext.Provider>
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
