import React, { useRef, useState } from "react";
import { StyleSheet, Text, View, type TextInput } from "react-native";
import { router, type Href } from "expo-router";
import { isHostedServer, setServerUrl } from "@core/config/serverUrl";
import { EmailField, ServerField } from "@features/auth/components/AuthFields";
import type { SignInFields, SignInMode } from "@features/auth/useSignIn";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { FormNotice } from "@shared/components/FormNotice";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { TextField } from "@shared/components/TextField";
import { useTheme } from "@shared/hooks/useTheme";
import { PRIVACY_URL, TERMS_URL, openExternalLink } from "@shared/lib/externalLinks";
import { FONT } from "@theme/typography";

const MODES = [
  { value: "login" as const, label: "Sign in" },
  { value: "register" as const, label: "Register" },
];

/** Signs in or makes an account, on the server the person chose. */
export function AuthForm({
  fields,
  onEdit,
  notice,
  error,
  busy,
  onSubmit,
  onChangeMode,
  onForgot,
}: {
  fields: SignInFields;
  onEdit: (patch: Partial<SignInFields>) => void;
  notice: string | null;
  error: string | null;
  busy: boolean;
  onSubmit: (mode: SignInMode) => void;
  onChangeMode: () => void;
  onForgot: () => void;
}) {
  const [mode, setMode] = useState<SignInMode>("login");
  const usernameInput = useRef<TextInput>(null);
  const fullNameInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const registering = mode === "register";
  const ready =
    fields.email.length > 0 &&
    fields.password.length > 0 &&
    (!registering || fields.username.length > 0);
  const submit = () => {
    if (ready && !busy) onSubmit(mode);
  };

  return (
    <>
      <SegmentedControl
        items={MODES}
        value={mode}
        accessibilityLabel="Sign in or register"
        onChange={(next) => {
          setMode(next);
          onChangeMode();
        }}
      />

      {notice ? <FormNotice tone="info">{notice}</FormNotice> : null}
      {error ? <FormNotice>{error}</FormNotice> : null}

      <EmailField
        value={fields.email}
        onChange={(email) => onEdit({ email })}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => (registering ? usernameInput : passwordInput).current?.focus()}
      />
      {registering ? (
        <TextField
          ref={usernameInput}
          label="Username"
          value={fields.username}
          onChangeText={(username) => onEdit({ username })}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username-new"
          textContentType="none"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => fullNameInput.current?.focus()}
        />
      ) : null}
      {registering ? (
        <TextField
          ref={fullNameInput}
          label="Full name (optional)"
          value={fields.fullName}
          onChangeText={(fullName) => onEdit({ fullName })}
          autoCapitalize="words"
          autoCorrect={false}
          autoComplete="name"
          textContentType="name"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordInput.current?.focus()}
        />
      ) : null}
      <TextField
        ref={passwordInput}
        label="Password"
        value={fields.password}
        onChangeText={(password) => onEdit({ password })}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete={registering ? "new-password" : "current-password"}
        textContentType={registering ? "newPassword" : "password"}
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      <ServerField value={fields.server} onChange={(server) => onEdit({ server })} />

      <Button
        full
        label={registering ? "Create account" : "Sign in"}
        onPress={submit}
        disabled={!ready}
        busy={busy}
      />

      <View>
        {registering ? null : <Button kind="plain" label="Forgot password?" onPress={onForgot} />}
        <Button
          kind="plain"
          label="Have an invitation? Accept it"
          onPress={() => {
            // The invitation is looked up on the server chosen here.
            void setServerUrl(fields.server);
            router.push("/accept-invite" as Href);
          }}
        />
      </View>

      {isHostedServer(fields.server) ? <LegalNote /> : null}
    </>
  );
}

function LegalNote() {
  const T = useTheme();
  const link = [styles.link, { color: T.accentText }];
  return (
    <AppText variant="footnote" tone="secondary" style={styles.legal}>
      By continuing, you agree to the{" "}
      <Text style={link} accessibilityRole="link" onPress={() => openExternalLink(TERMS_URL)}>
        Terms of Service
      </Text>{" "}
      and the{" "}
      <Text style={link} accessibilityRole="link" onPress={() => openExternalLink(PRIVACY_URL)}>
        Privacy Policy
      </Text>
      .
    </AppText>
  );
}

const styles = StyleSheet.create({
  legal: { textAlign: "center" },
  link: { fontWeight: FONT.semibold },
});
