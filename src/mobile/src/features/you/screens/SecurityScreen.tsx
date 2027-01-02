import React, { useCallback, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, ScrollView, StyleSheet, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { ArrowsClockwise, HardDrives, Key, ShieldCheck, ShieldSlash } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { MfaEnrollFlow } from "@features/auth/components/MfaEnrollFlow";
import { RecoveryCodes } from "@features/auth/components/RecoveryCodes";
import { mfaApi } from "@features/auth/mfaApi";
import { CodePromptSheet } from "@features/you/components/CodePromptSheet";
import { useClearDevices } from "@features/you/useClearDevices";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { PartRow } from "@shared/components/PartState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SheetHeader } from "@shared/components/SheetHeader";
import { StatusPill } from "@shared/components/StatusPill";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

const FEW_CODES = 3;

export function SecurityScreen() {
  const T = useTheme();
  const [enrolling, setEnrolling] = useState(false);
  const { clearDevices, clearing } = useClearDevices();

  const finish = useCallback(() => setEnrolling(false), []);

  if (enrolling) return <EnrollScreen onDone={finish} />;

  return (
    <Screen background="grouped" header={<ScreenHeader title="Security" />}>
      <ScreenScroll>
        <TwoFactorSection onEnroll={() => setEnrolling(true)} />
        <ListGroup
          title="Data on your devices"
          footer="Deletes what your phones and browsers have stored. It loads again from the server."
        >
          <ListRow
            icon={HardDrives}
            title="Clear all devices"
            destructive
            disabled={clearing}
            trailing={clearing ? <ActivityIndicator size="small" color={T.textDim} /> : undefined}
            onPress={() => void clearDevices()}
          />
        </ListGroup>
      </ScreenScroll>
    </Screen>
  );
}

function EnrollScreen({ onDone }: { onDone: () => void }) {
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        onDone();
        return true;
      });
      return () => subscription.remove();
    }, [onDone]),
  );
  return (
    <Screen background="grouped" header={<ScreenHeader title="Two-factor setup" onBack={onDone} />}>
      <ScreenScroll keyboard>
        <MfaEnrollFlow onDone={onDone} />
      </ScreenScroll>
    </Screen>
  );
}

function TwoFactorSection({ onEnroll }: { onEnroll: () => void }) {
  const { isAuthenticated } = useAuth();
  const [asking, setAsking] = useState(false);
  const [action, setAction] = useState<"disable" | "regenerate">("regenerate");
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const status = useQuery({
    queryKey: ["mfa-status"],
    enabled: isAuthenticated,
    queryFn: () => mfaApi.getMfaStatus(),
    // The setup in this screen changes it, and comes back here.
    refetchOnMount: "always",
  });

  const ask = (next: typeof action) => {
    setAction(next);
    setNewCodes(null);
    setAsking(true);
  };

  const submit = async (code: string) => {
    if (action === "disable") {
      await mfaApi.disableMfa(code);
      setAsking(false);
      Alert.alert("Two-factor is off", "Signing in asks only for your password.");
    } else {
      const { recoveryCodes } = await mfaApi.regenerateRecoveryCodes(code);
      setNewCodes(recoveryCodes);
      // The codes of before are void now, so the sheet comes back when it was closed meanwhile.
      setAsking(true);
    }
    void status.refetch();
  };

  if (!status.data) {
    return (
      <ListGroup title="Two-factor authentication">
        <PartRow icon={ShieldCheck} title="Authenticator app" query={status} />
      </ListGroup>
    );
  }

  const { enabled, remainingRecoveryCodes: codesLeft } = status.data;
  if (!enabled) {
    return (
      <ListGroup
        title="Two-factor authentication"
        footer="Signing in then also asks for a code from an app on your phone."
      >
        <ListRow icon={ShieldSlash} title="Authenticator app" value="Off" />
        <View style={styles.action}>
          <Button full label="Set up two-factor" onPress={onEnroll} />
        </View>
      </ListGroup>
    );
  }

  const fewCodes = codesLeft < FEW_CODES;
  return (
    <>
      <ListGroup
        title="Two-factor authentication"
        footer={
          fewCodes
            ? "You are running low on recovery codes. Make new ones before you need them."
            : "A recovery code signs you in when you lose your authenticator app. Each one works once."
        }
      >
        <ListRow
          icon={ShieldCheck}
          title="Authenticator app"
          trailing={<StatusPill label="On" tone="success" />}
        />
        <ListRow
          icon={Key}
          title="Recovery codes left"
          value={fewCodes ? undefined : String(codesLeft)}
          trailing={fewCodes ? <StatusPill label={String(codesLeft)} tone="warning" /> : undefined}
        />
        <ListRow
          icon={ArrowsClockwise}
          title="Make new recovery codes"
          chevron
          onPress={() => ask("regenerate")}
        />
        <ListRow
          icon={ShieldSlash}
          title="Turn off two-factor"
          destructive
          onPress={() => ask("disable")}
        />
      </ListGroup>

      <CodePromptSheet
        visible={asking}
        title={action === "disable" ? "Turn off two-factor" : "New recovery codes"}
        text={
          action === "disable"
            ? "Signing in will ask only for your password."
            : "The codes you have now stop working."
        }
        actionLabel={action === "disable" ? "Turn off" : "Make new codes"}
        danger={action === "disable"}
        result={
          newCodes ? (
            <>
              <SheetHeader
                title="New recovery codes"
                actions={[{ label: "Done", onPress: () => setAsking(false) }]}
              />
              <ScrollView contentContainerStyle={styles.codes}>
                <AppText variant="callout" tone="secondary">
                  Your old codes no longer work. Keep these in a safe place.
                </AppText>
                <RecoveryCodes codes={newCodes} />
              </ScrollView>
            </>
          ) : undefined
        }
        onSubmit={submit}
        onClose={() => setAsking(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  action: { padding: SPACE.lg },
  codes: { gap: SPACE.lg, paddingHorizontal: GUTTER, paddingBottom: SPACE.sm },
});
