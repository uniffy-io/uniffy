import React, { useEffect, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { useAuth } from "@core/providers/AuthContext";
import { EntryScreen } from "@features/auth/components/EntryScreen";
import { MfaEnrollFlow } from "@features/auth/components/MfaEnrollFlow";
import { useSignOut } from "@features/auth/useSignOut";
import { Button } from "@shared/components/Button";
import { LoadingState } from "@shared/components/LoadingState";

/**
 * Setting up a second factor between login and session, when the organization or the platform
 * demands one and the user has none. The enrollment token is made the active bearer so the
 * MfaService accepts the calls, and navigation is held until the setup yields real tokens.
 */
export function EnrollMfaScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { beginForcedEnrollment, setHoldNavigation } = useAuth();
  const { signOut, signingOut } = useSignOut();

  // Taken over during the first render, before MfaEnrollFlow mounts and calls the server. An
  // effect here would run after the one of the child, whose call would go out unauthorised.
  useState(() => {
    if (token) beginForcedEnrollment(token);
    return null;
  });

  useEffect(() => {
    if (token) setHoldNavigation(true);
  }, [token, setHoldNavigation]);

  // AuthGate opens the next screen in both cases, with a stack that has no sign-in below it.
  const letGo = () => setHoldNavigation(false);
  const cancel = async () => {
    if (await signOut()) letGo();
  };

  return (
    <EntryScreen title="One more step" text="Your organization requires two-factor authentication.">
      {token ? <MfaEnrollFlow onDone={letGo} /> : <LoadingState rows={4} leading="none" />}
      <Button
        kind="plain"
        label="Cancel and sign out"
        onPress={() => void cancel()}
        disabled={signingOut}
      />
    </EntryScreen>
  );
}
