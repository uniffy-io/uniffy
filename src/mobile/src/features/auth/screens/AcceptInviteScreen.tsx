import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { EnvelopeSimple } from "phosphor-react-native";
import { authApi } from "@core/auth/authApi";
import { getServerUrl } from "@core/config/serverUrl";
import { useAuth } from "@core/providers/AuthContext";
import {
  MEMBER_LIMIT_MESSAGE,
  isMemberLimitReached,
  isSignInRequired,
  resolveAcceptState,
} from "@features/auth/acceptInviteState";
import { authErrorMessage } from "@features/auth/authError";
import { EntryScreen } from "@features/auth/components/EntryScreen";
import { useSignOut } from "@features/auth/useSignOut";
import { FormNotice } from "@shared/components/FormNotice";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { TextField } from "@shared/components/TextField";
import { openRoute } from "@shared/navigation/openRoute";
import { GUTTER, SPACE } from "@theme/tokens";

const MIN_PASSWORD_LENGTH = 8;
const AVATAR_SIZE = 40;

type InvitePreview = {
  email: string;
  organizationName: string;
  inviterDisplayName?: string;
  accountExists: boolean;
};

export function AcceptInviteScreen() {
  const params = useLocalSearchParams<{ token?: string }>();
  const { user, organizationId, setHoldNavigation } = useAuth();
  const [token, setToken] = useState(params.token ?? "");
  const [tokenInput, setTokenInput] = useState("");
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(!!params.token);
  const [error, setError] = useState<string | null>(null);
  const [signInRequired, setSignInRequired] = useState(false);

  useEffect(() => {
    setHoldNavigation(true);
    return () => setHoldNavigation(false);
  }, [setHoldNavigation]);

  const loadPreview = useCallback(async (code: string) => {
    setLoading(true);
    setError(null);
    setSignInRequired(false);
    try {
      const response = await authApi.getInvitation(code);
      setPreview({
        email: response.email,
        organizationName: response.organizationName,
        inviterDisplayName: response.inviterDisplayName,
        accountExists: response.accountExists,
      });
      setToken(code);
    } catch (err) {
      setError(authErrorMessage(err, getServerUrl()));
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, []);

  // The token of a link comes from outside, so its preview is loaded by an effect. What the
  // compiler sees in it is the loading flag that is raised before the request.
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler
    if (params.token) loadPreview(params.token);
  }, [params.token, loadPreview]);

  const toSignIn = () => {
    setHoldNavigation(false);
    router.dismissTo("/auth" as Href);
  };
  const leave = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const code = tokenInput.trim();
  const state = preview
    ? resolveAcceptState({
        email: preview.email,
        accountExists: preview.accountExists,
        signInRequired,
        signedInEmail: user?.email ?? null,
      })
    : null;

  return (
    <EntryScreen
      title="Accept invitation"
      text={
        preview || loading ? undefined : "Paste the invitation code from your email to continue."
      }
    >
      {loading ? (
        <LoadingState rows={2} />
      ) : preview ? (
        <InvitationCard preview={preview} />
      ) : (
        <View style={styles.form}>
          {error ? <FormNotice>{error}</FormNotice> : null}
          <TextField
            label="Invitation code"
            value={tokenInput}
            onChangeText={setTokenInput}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={() => (code ? void loadPreview(code) : undefined)}
          />
          <Button full label="Continue" onPress={() => void loadPreview(code)} disabled={!code} />
        </View>
      )}
      {preview && !loading ? (
        state === "sign-in" ? (
          <View style={styles.form}>
            <AppText variant="callout" tone="secondary">
              {`You already have an account for ${preview.email}. Sign in, then accept the invitation from your organizations list.`}
            </AppText>
            <Button full label="Go to sign in" onPress={toSignIn} />
          </View>
        ) : state === "invitations" ? (
          <View style={styles.form}>
            <AppText variant="callout" tone="secondary">
              {`You are signed in as ${preview.email}. Accept the invitation from your organizations list.`}
            </AppText>
            <Button
              full
              label="Open organizations"
              // Without an organization AuthGate opens the list, once nothing holds it back.
              onPress={() =>
                organizationId ? openRoute("/you/organization") : setHoldNavigation(false)
              }
            />
          </View>
        ) : state === "sign-out" ? (
          <OtherAccount invited={preview.email} signedIn={user?.email ?? ""} />
        ) : (
          <NewAccount
            token={token}
            organizationName={preview.organizationName}
            onSignInRequired={() => setSignInRequired(true)}
          />
        )
      ) : null}
      {user ? (
        <Button kind="plain" label="Not now" onPress={leave} />
      ) : state === "sign-in" ? null : (
        <Button kind="plain" label="Back to sign in" onPress={toSignIn} />
      )}
    </EntryScreen>
  );
}

function InvitationCard({ preview }: { preview: InvitePreview }) {
  const { email, organizationName, inviterDisplayName } = preview;
  return (
    <ListGroup>
      <ListRow
        leading={<Avatar name={organizationName} size={AVATAR_SIZE} shape="org" />}
        title={organizationName}
        titleLines={2}
        subtitle={inviterDisplayName ? `Invited by ${inviterDisplayName}` : undefined}
      />
      <ListRow icon={EnvelopeSimple} iconSlot={AVATAR_SIZE} title={email} titleLines={2} />
    </ListGroup>
  );
}

/** Two sessions cannot share the phone, and only a sign out saves and clears what this one left. */
function OtherAccount({ invited, signedIn }: { invited: string; signedIn: string }) {
  const { signOut, signingOut } = useSignOut();
  return (
    <View style={styles.form}>
      <AppText variant="callout" tone="secondary">
        {`This invitation is for ${invited}, and you are signed in as ${signedIn}. Sign out to accept it.`}
      </AppText>
      <Button full label="Sign out" busy={signingOut} onPress={() => void signOut()} />
    </View>
  );
}

function NewAccount({
  token,
  organizationName,
  onSignInRequired,
}: {
  token: string;
  organizationName: string;
  onSignInRequired: () => void;
}) {
  const { acceptInvitation, setHoldNavigation } = useAuth();
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const ready = username.trim().length > 0 && password.length >= MIN_PASSWORD_LENGTH;

  const accept = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await acceptInvitation(
        token,
        username.trim(),
        password,
        fullName.trim() || undefined,
      );
      if (result.status === "enroll") {
        router.replace({
          pathname: "/enroll-mfa",
          params: { token: result.enrollmentToken },
        } as Href);
      } else {
        // AuthGate opens the app. A route change of our own would undo its fresh stack.
        setHoldNavigation(false);
      }
    } catch (err) {
      if (isSignInRequired(err)) onSignInRequired();
      else setError(isMemberLimitReached(err) ? MEMBER_LIMIT_MESSAGE : authErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.form}>
      <AppText variant="title3" accessibilityRole="header">
        Set up your account
      </AppText>
      {error ? <FormNotice>{error}</FormNotice> : null}
      <TextField
        label="Username"
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username-new"
      />
      <TextField
        label="Full name (optional)"
        value={fullName}
        onChangeText={setFullName}
        autoCapitalize="words"
        autoCorrect={false}
        autoComplete="name"
      />
      <TextField
        label="Password"
        help={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        returnKeyType="go"
        onSubmitEditing={() => void accept()}
      />
      <Button
        full
        label={`Join ${organizationName}`}
        onPress={() => void accept()}
        disabled={!ready}
        busy={submitting}
      />
    </View>
  );
}

const styles = StyleSheet.create({ form: { gap: SPACE.lg, marginHorizontal: GUTTER } });
