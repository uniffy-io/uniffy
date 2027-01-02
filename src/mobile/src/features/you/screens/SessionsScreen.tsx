import React from "react";
import { Alert } from "react-native";
import { Desktop, DeviceMobile, Globe, SignOut } from "phosphor-react-native";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useSessions } from "@features/you/useSessions";
import { ErrorState } from "@shared/components/ErrorState";
import { IconButton } from "@shared/components/IconButton";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";

function deviceIcon(label: string) {
  if (/mobile|iphone|ipad|android/i.test(label)) return DeviceMobile;
  if (/desktop|mac|windows|linux/i.test(label)) return Desktop;
  return Globe;
}

function deviceName(label: string): string {
  return label || "Unknown device";
}

export function SessionsScreen() {
  const {
    sessions,
    loaded,
    failed,
    fetching,
    refetch,
    revokeSession,
    revokingId,
    revokeOtherSessions,
    isRevokingOthers,
  } = useSessions();
  const refresh = usePullRefresh(refetch);
  const current = sessions.filter((session) => session.isCurrent);
  const others = sessions.filter((session) => !session.isCurrent);

  const confirmRevoke = (sessionId: string, name: string) => {
    Alert.alert("Sign out this device?", `"${name}" has to sign in again.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Sign out", style: "destructive", onPress: () => revokeSession(sessionId) },
    ]);
  };

  const confirmRevokeOthers = () => {
    const count = others.length;
    Alert.alert(
      "Sign out all other devices?",
      count === 1
        ? "One other device has to sign in again."
        : `${count} other devices have to sign in again.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign out all", style: "destructive", onPress: () => revokeOtherSessions() },
      ],
    );
  };

  return (
    <Screen background="grouped" header={<ScreenHeader title="Sessions" />}>
      <ScreenScroll
        refresh={refresh}
        state={loaded ? "ready" : failed ? "error" : "loading"}
        error={
          <ErrorState
            title="Sessions could not be loaded"
            onRetry={() => void refetch()}
            retrying={fetching}
          />
        }
      >
        <ListGroup title="This device">
          {current.map((session) => (
            <ListRow
              key={session.id}
              icon={deviceIcon(session.deviceLabel)}
              title={deviceName(session.deviceLabel)}
              subtitle={session.lastActivityFormatted}
            />
          ))}
          {others.length > 0 ? (
            <ListRow
              icon={SignOut}
              title={isRevokingOthers ? "Signing out..." : "Sign out all other devices"}
              destructive
              disabled={isRevokingOthers}
              onPress={confirmRevokeOthers}
            />
          ) : null}
        </ListGroup>

        {others.length > 0 ? (
          <ListGroup title="Other devices">
            {others.map((session) => {
              const name = deviceName(session.deviceLabel);
              return (
                <ListRow
                  key={session.id}
                  icon={deviceIcon(session.deviceLabel)}
                  title={name}
                  subtitle={session.lastActivityFormatted}
                  trailing={
                    <IconButton
                      icon={SignOut}
                      label={`Sign out ${name}, ${session.lastActivityFormatted}`}
                      tone="secondary"
                      disabled={revokingId !== null || isRevokingOthers}
                      onPress={() => confirmRevoke(session.id, name)}
                    />
                  }
                />
              );
            })}
          </ListGroup>
        ) : null}
      </ScreenScroll>
    </Screen>
  );
}
