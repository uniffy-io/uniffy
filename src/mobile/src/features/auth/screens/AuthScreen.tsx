import React, { useCallback } from "react";
import { BackHandler, Image, StyleSheet, View, useWindowDimensions } from "react-native";
import { useFocusEffect, useIsFocused } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@core/providers/AuthContext";
import { DarkThemeProvider } from "@core/providers/ThemeContext";
import { ACCOUNT_RESTORED } from "@features/auth/accountRestore";
import { BrandBackdrop } from "@features/auth/components/BrandBackdrop";
import { AuthForm } from "@features/auth/components/AuthForm";
import { MfaStep } from "@features/auth/components/MfaStep";
import { ResetStep } from "@features/auth/components/ResetStep";
import { RestoreStep } from "@features/auth/components/RestoreStep";
import { useSignIn } from "@features/auth/useSignIn";
import { AppText } from "@shared/components/AppText";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Wordmark } from "@shared/components/Wordmark";
import { withAlpha } from "@theme/colorUtils";
import { BRAND, DARK } from "@theme/theme";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

// The mark takes a share of the window, so the card starts at the same place in every step.
const HEADER_SHARE = 0.24;
const HEADER_HEIGHT = 176;

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const headerHeight = Math.max(height * HEADER_SHARE - insets.top, HEADER_HEIGHT);
  // It stays mounted below the page of an invitation, which has dark text at the clock.
  const focused = useIsFocused();

  return (
    <View style={styles.root}>
      {focused ? <StatusBar style="light" /> : null}
      <BrandBackdrop />
      {/* Outside of the scroll view, so nothing scrolls behind the clock. */}
      <View style={[styles.fill, { paddingTop: insets.top }]}>
        <ScreenScroll
          keyboard
          gap={0}
          contentInsetAdjustmentBehavior="never"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + SPACE.xxl }]}
        >
          <View style={[styles.header, { minHeight: headerHeight }]}>
            <Image
              source={require("../../../../assets/images/uniffy-logo.png")}
              style={styles.logo}
              resizeMode="contain"
              accessible={false}
            />
            <Wordmark size={34} tone="brand" />
            <AppText variant="subhead" weight="medium" style={styles.tagline}>
              Teamwork - simplified, amplified, unified.
            </AppText>
          </View>
          <View style={styles.card}>
            {/* The gradient behind it is dark in both themes. */}
            <DarkThemeProvider>
              <SurfaceLevelContext.Provider value="card">
                <CurrentStep />
              </SurfaceLevelContext.Provider>
            </DarkThemeProvider>
          </View>
        </ScreenScroll>
      </View>
    </View>
  );
}

function CurrentStep() {
  const { signInNotice } = useAuth();
  const flow = useSignIn();
  const { step, fields, error, busy, goTo } = flow;
  const inForm = step.kind === "form";

  // The steps are one route, so back would leave the app.
  useFocusEffect(
    useCallback(() => {
      if (inForm) return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!busy) goTo("form");
        return true;
      });
      return () => subscription.remove();
    }, [inForm, busy, goTo]),
  );

  switch (step.kind) {
    case "restore":
      return (
        <RestoreStep
          deletion={step.deletion}
          error={error}
          busy={busy}
          onRestore={(secondFactor) => void flow.restore(secondFactor)}
          onEdit={flow.clearError}
          onKeep={() => goTo("form")}
        />
      );
    case "mfa":
      return (
        <MfaStep
          methods={step.methods}
          restored={flow.restored}
          error={error}
          busy={busy}
          onVerify={(secondFactor) => void flow.verify(secondFactor)}
          onEdit={flow.clearError}
          onBack={() => goTo("form")}
        />
      );
    case "reset":
      return (
        <ResetStep
          fields={fields}
          onEdit={flow.edit}
          error={error}
          busy={busy}
          onSend={flow.sendReset}
          onBack={() => goTo("form")}
        />
      );
    case "form":
      return (
        <AuthForm
          fields={fields}
          onEdit={flow.edit}
          notice={flow.restored ? `${ACCOUNT_RESTORED} Sign in to continue.` : signInNotice}
          error={error}
          busy={busy}
          onSubmit={(mode) => void flow.submit(mode)}
          onChangeMode={flow.clearError}
          onForgot={() => goTo("reset")}
        />
      );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BRAND.midnight },
  fill: { flex: 1 },
  content: { paddingTop: 0, paddingHorizontal: GUTTER },
  header: { alignItems: "center", justifyContent: "flex-end", paddingBottom: SPACE.xl },
  logo: { width: 72, height: 72, marginBottom: SPACE.xs },
  tagline: { color: BRAND.white, textAlign: "center", marginTop: SPACE.xs },
  card: {
    gap: SPACE.lg,
    padding: SPACE.xl,
    borderRadius: RADIUS.sheet,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: withAlpha(BRAND.white, 0.1),
    backgroundColor: withAlpha(DARK.pageBg, 0.72),
  },
});
