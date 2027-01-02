import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { SvgXml } from "react-native-svg";
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "phosphor-react-native";
import { addOnlineListener } from "@core/api/connectivity";
import { useAuth } from "@core/providers/AuthContext";
import { authErrorMessage } from "@features/auth/authError";
import { RecoveryCodes } from "@features/auth/components/RecoveryCodes";
import {
  SecondFactorField,
  secondFactorComplete,
} from "@features/auth/components/SecondFactorField";
import { mfaApi } from "@features/auth/mfaApi";
import { decodeQrSvg } from "@features/auth/qrSvg";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { ErrorState } from "@shared/components/ErrorState";
import { IconButton } from "@shared/components/IconButton";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

type Phase = "loading" | "scan" | "codes" | "error";

const QR_SIZE = 176;
// Scanners need dark dots on a light ground, in the dark theme too.
const QR_GROUND = "#ffffff";

/** Groups of four, for the people who type the key. */
function readableKey(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(" ") ?? secret;
}

/**
 * Sets up an authenticator app and ends with the recovery codes. The server answers the first code
 * with new session tokens, since the old ones stop working, and those are taken over here for both
 * the settings and the sign-in that forces this step.
 */
export function MfaEnrollFlow({ onDone }: { onDone: () => void }) {
  const { completeEnrollment } = useAuth();
  const [phase, setPhase] = useState<Phase>("loading");
  const [secret, setSecret] = useState("");
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [secretCopied, setSecretCopied] = useState(false);

  const begin = useCallback(async () => {
    setPhase("loading");
    setError(null);
    try {
      const response = await mfaApi.beginEnrollment();
      setSecret(response.secretB32);
      setQrSvg(response.qrSvgBase64 ? decodeQrSvg(response.qrSvgBase64) : null);
      setPhase("scan");
    } catch (err) {
      setError(authErrorMessage(err));
      setPhase("error");
    }
  }, []);

  // The server makes the secret and the QR code, so the first thing here is a request. What the
  // compiler sees in it is the loading phase it starts with.
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler
    begin();
  }, [begin]);

  useEffect(() => {
    if (phase !== "error") return;
    return addOnlineListener((online) => {
      if (online) void begin();
    });
  }, [phase, begin]);

  const ready = secondFactorComplete({ code, method: "totp" });

  const confirm = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await mfaApi.confirmEnrollment(code.trim());
      // Take over the fresh tokens before anything else uses the bearer.
      await completeEnrollment({
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
        organizationId: response.organizationId,
        organizationSlug: response.organizationSlug,
        organizationRole: response.organizationRole,
        assetCookie: response.assetCookie,
      });
      setRecoveryCodes(response.recoveryCodes);
      setPhase("codes");
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (phase === "loading") return <LoadingState rows={4} leading="none" />;

  if (phase === "error") {
    return (
      <ErrorState
        title="The setup could not be started"
        text={error ?? undefined}
        onRetry={begin}
      />
    );
  }

  if (phase === "codes") {
    return (
      <View style={styles.section}>
        <Intro
          title="Two-factor is on"
          text="Keep these recovery codes in a safe place. Each one works once if you lose your authenticator app."
        />
        <RecoveryCodes codes={recoveryCodes} />
        <Button full label="Done" onPress={onDone} />
      </View>
    );
  }

  return (
    <>
      <View style={styles.section}>
        <Intro
          title="Set up your authenticator app"
          text="Copy the setup key into the app, or scan the code with another device."
        />
        {qrSvg ? (
          <View style={styles.qr} accessible accessibilityRole="image" accessibilityLabel="QR code">
            <SvgXml xml={qrSvg} width={QR_SIZE} height={QR_SIZE} />
          </View>
        ) : null}
      </View>

      <ListGroup title="Setup key">
        <ListRow
          title={readableKey(secret)}
          titleLines={3}
          trailing={
            <IconButton
              icon={secretCopied ? Check : Copy}
              label={secretCopied ? "Copied" : "Copy the setup key"}
              tone={secretCopied ? "success" : "secondary"}
              onPress={() => {
                void Clipboard.setStringAsync(secret);
                setSecretCopied(true);
              }}
            />
          }
        />
      </ListGroup>

      <View style={styles.section}>
        <SecondFactorField
          value={{ code, method: "totp" }}
          onChangeCode={setCode}
          error={error}
          onSubmit={() => void confirm()}
        />
        <Button
          full
          label="Turn on two-factor"
          onPress={() => void confirm()}
          disabled={!ready}
          busy={submitting}
        />
      </View>
    </>
  );
}

function Intro({ title, text }: { title: string; text: string }) {
  return (
    <View style={styles.intro}>
      <AppText variant="title2" accessibilityRole="header">
        {title}
      </AppText>
      <AppText variant="callout" tone="secondary">
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: SPACE.lg, paddingHorizontal: GUTTER },
  intro: { gap: SPACE.xs },
  qr: {
    alignSelf: "center",
    padding: SPACE.md,
    borderRadius: RADIUS.menu,
    borderCurve: "continuous",
    backgroundColor: QR_GROUND,
  },
});
