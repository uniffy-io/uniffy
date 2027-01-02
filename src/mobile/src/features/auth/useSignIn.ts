import { useState } from "react";
import { Alert, Keyboard } from "react-native";
import { router, type Href } from "expo-router";
import { authApi } from "@core/auth/authApi";
import { getServerUrl, isServerAddress, setServerUrl } from "@core/config/serverUrl";
import { useAuth, type LoginResult } from "@core/providers/AuthContext";
import {
  ACCOUNT_RESTORED,
  describeRestoreFailure,
  type PendingDeletion,
} from "@features/auth/accountRestore";
import { NO_ADDRESS, authErrorMessage, serverProblem } from "@features/auth/authError";

export type SignInMode = "login" | "register";
export type SecondFactor = { code: string; method: "totp" | "recovery_code" };

export type SignInFields = {
  server: string;
  email: string;
  password: string;
  username: string;
  fullName: string;
};

type Step =
  | { kind: "form" }
  | { kind: "reset" }
  | { kind: "mfa"; challengeToken: string; methods: string[] }
  | { kind: "restore"; deletion: PendingDeletion };

const FORM: Step = { kind: "form" };

/** Everything between an empty form and a session: second factor, forced setup, a restore. */
export function useSignIn() {
  const { login, verifyMfa, register, setHoldNavigation, setLoginSplashVisible, setSignInNotice } =
    useAuth();
  const [step, setStep] = useState<Step>(FORM);
  const [fields, setFields] = useState<SignInFields>(() => ({
    server: getServerUrl(),
    email: "",
    password: "",
    username: "",
    fullName: "",
  }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The restore went through, but the sign-in after it still waits for a code or another try.
  const [restored, setRestored] = useState(false);

  // Tokens may land while a request is still running, and AuthGate must not redirect until the
  // splash has played, so navigation waits from before the request on.
  const run = async (work: () => Promise<void>) => {
    Keyboard.dismiss();
    setError(null);
    setBusy(true);
    setHoldNavigation(true);
    try {
      await work();
    } catch (err) {
      setError(authErrorMessage(err, getServerUrl()));
      setHoldNavigation(false);
    } finally {
      setBusy(false);
    }
  };

  // Shared by the form and by a restore, which signs in again with the same credentials.
  const signIn = async (): Promise<LoginResult["status"]> => {
    const result = await login(fields.email.trim(), fields.password);
    switch (result.status) {
      case "mfa":
        // The splash plays only after full success, so the code is asked for right here.
        setStep({
          kind: "mfa",
          challengeToken: result.challengeToken,
          methods: result.methods,
        });
        setHoldNavigation(false);
        break;
      case "enroll":
        // The organization wants a second factor and there is none yet. Navigation stays held,
        // and the setup screen lets go of it once real tokens arrive.
        router.push({
          pathname: "/enroll-mfa",
          params: { token: result.enrollmentToken },
        } as Href);
        break;
      case "pending_deletion":
        // The password was right, but there is no session until the account is restored.
        setStep({
          kind: "restore",
          deletion: {
            restoreToken: result.restoreToken,
            scheduledFor: result.scheduledFor,
            secondFactorRequired: result.secondFactorRequired,
            paidPlanEnded: result.paidPlanEnded,
          },
        });
        setHoldNavigation(false);
        break;
      default:
        setLoginSplashVisible(true);
    }
    return result.status;
  };

  const hasAddress = () => {
    const valid = isServerAddress(fields.server);
    setError(valid ? null : NO_ADDRESS);
    return valid;
  };

  const submit = async (mode: SignInMode) => {
    setSignInNotice(null);
    setRestored(false);
    if (!hasAddress()) return;
    await run(async () => {
      // Every request goes to the chosen server from here on.
      await setServerUrl(fields.server);
      if (mode === "login") {
        await signIn();
        return;
      }
      const { email, username, password, fullName } = fields;
      await register(email.trim(), username.trim(), password, fullName.trim() || undefined);
      setLoginSplashVisible(true);
    });
  };

  const verify = ({ code, method }: SecondFactor) =>
    run(async () => {
      if (step.kind !== "mfa") return;
      await verifyMfa(step.challengeToken, code, method);
      setLoginSplashVisible(true);
    });

  const restore = (secondFactor?: SecondFactor) =>
    run(async () => {
      if (step.kind !== "restore") return;
      try {
        await authApi.restoreAccount(step.deletion.restoreToken, secondFactor);
      } catch (err) {
        const failure = describeRestoreFailure(err);
        if (failure.backToSignIn) setStep(FORM);
        setError(failure.message);
        setHoldNavigation(false);
        return;
      }
      // The account is active again, so signing in takes its usual path, second factor included.
      setStep(FORM);
      try {
        // Every outcome but a pending code leaves this screen, so the confirmation outlives it.
        if ((await signIn()) === "mfa") setRestored(true);
        else Alert.alert("Account restored", ACCOUNT_RESTORED);
      } catch (err) {
        setRestored(true);
        throw err;
      }
    });

  /** Whether a server took the request. */
  const sendReset = async (): Promise<boolean> => {
    Keyboard.dismiss();
    if (!hasAddress()) return false;
    setBusy(true);
    try {
      await setServerUrl(fields.server);
      await authApi.sendPasswordReset(fields.email.trim());
      return true;
    } catch (err) {
      // A refusal stays hidden, since it could tell whether the email has an account.
      const problem = serverProblem(err, getServerUrl());
      setError(problem ?? null);
      return !problem;
    } finally {
      setBusy(false);
    }
  };

  const goTo = (kind: "form" | "reset") => {
    setStep({ kind });
    setError(null);
  };

  return {
    step,
    fields,
    edit: (patch: Partial<SignInFields>) => setFields((current) => ({ ...current, ...patch })),
    error,
    clearError: () => setError(null),
    busy,
    restored,
    submit,
    verify,
    restore,
    sendReset,
    goTo,
  };
}
