import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "@core/api/settingsApi";
import { useAuth } from "@core/providers/AuthContext";
import { AppText } from "@shared/components/AppText";
import { ListGroup } from "@shared/components/ListGroup";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { ToggleRow } from "@shared/components/ToggleRow";
import { readState } from "@shared/lib/failedRead";
import { userFacingError } from "@shared/lib/userFacingError";
import { SPACE } from "@theme/tokens";

type Prefs = {
  toastEnabled: boolean;
  emailEnabled: boolean;
  emailFrequency: string;
};

const SETTINGS_QUERY_KEY = ["settings", "effective"];
const SAVE_KEY = ["settings", "notifications"];

const FREQUENCIES = [
  { value: "instant", label: "Instant" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
];

export function NotificationPreferencesScreen() {
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  // What was changed here, on top of what the server knows.
  const [edits, setEdits] = useState<Partial<Prefs>>({});

  const settings = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    enabled: isAuthenticated,
    queryFn: () => settingsApi.getEffectiveSettings(),
  });
  const profileId = settings.data?.profile?.id;
  const saved = settings.data?.effectiveSettings?.notifications;
  const prefs: Prefs = {
    toastEnabled: saved?.toastEnabled ?? true,
    emailEnabled: saved?.emailEnabled ?? false,
    emailFrequency: saved?.emailFrequency || "instant",
    ...edits,
  };

  const save = useMutation({
    mutationKey: SAVE_KEY,
    mutationFn: async (notifications: Prefs) => {
      if (profileId) await settingsApi.updateProfile({ profileId, notifications });
    },
    onError: (error) => {
      setEdits({});
      Alert.alert("Could not save the change", userFacingError(error, "Try again."));
    },
    onSettled: () => {
      // An answer from between two changes would show the second one as undone.
      if (queryClient.isMutating({ mutationKey: SAVE_KEY }) > 1) return;
      void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
    },
  });

  const update = (patch: Partial<Prefs>) => {
    setEdits((current) => ({ ...current, ...patch }));
    save.mutate({ ...prefs, ...patch });
  };

  return (
    <Screen background="grouped" header={<ScreenHeader title="Notifications" />}>
      <ScreenScroll state={readState(settings)} onRetry={() => void settings.refetch()}>
        <ListGroup title="In the app">
          <ToggleRow
            label="Show alerts"
            sub="A short message when something new happens"
            value={prefs.toastEnabled}
            onValueChange={(toastEnabled) => update({ toastEnabled })}
            disabled={!profileId}
          />
        </ListGroup>

        <ListGroup
          title="Email"
          footer="Push notifications are not available in the mobile app yet."
        >
          <ToggleRow
            label="Email notifications"
            sub="Get your activity by email"
            value={prefs.emailEnabled}
            onValueChange={(emailEnabled) => update({ emailEnabled })}
            disabled={!profileId}
          />
          {prefs.emailEnabled ? (
            <View style={styles.choice}>
              <AppText>How often</AppText>
              <SegmentedControl
                items={FREQUENCIES}
                value={prefs.emailFrequency}
                onChange={(emailFrequency) => update({ emailFrequency })}
                accessibilityLabel="How often"
              />
            </View>
          ) : null}
        </ListGroup>
      </ScreenScroll>
    </Screen>
  );
}

const styles = StyleSheet.create({ choice: { padding: SPACE.lg, gap: SPACE.md } });
