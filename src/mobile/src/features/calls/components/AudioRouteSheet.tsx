import React from "react";
import { Platform, StyleSheet } from "react-native";
import { Bluetooth, Headphones, Phone, SpeakerHigh } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { GUTTER, SPACE } from "@theme/tokens";
import { showAudioRoutePicker } from "@features/calls/livekit";
import { useAudioOutputs } from "@features/calls/useAudioOutputs";

const ROUTE_ICONS: Record<string, PhosphorIcon> = {
  bluetooth: Bluetooth,
  headset: Headphones,
  earpiece: Phone,
  default: Phone,
};

export function audioRouteIcon(routeId: string | undefined): PhosphorIcon {
  return (routeId && ROUTE_ICONS[routeId]) || SpeakerHigh;
}

export function AudioRouteSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { outputs, selected, select } = useAudioOutputs(visible);

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Audio output" />
      {outputs.length === 0 ? (
        <AppText variant="callout" tone="secondary" style={styles.empty}>
          There is nothing to choose from right now.
        </AppText>
      ) : null}
      {outputs.map((route) => (
        <SheetRow
          key={route.id}
          icon={audioRouteIcon(route.id)}
          title={route.label}
          selected={selected === route.id}
          onPress={() => {
            select(route.id);
            onClose();
          }}
        />
      ))}
      {/* iOS only ever reports two routes of its own; headsets, Bluetooth and
          AirPlay are chosen through the system picker. */}
      {Platform.OS === "ios" ? (
        <SheetRow
          icon={HEADER_ICONS.more.Icon}
          title="More outputs"
          subtitle="AirPods, Bluetooth, AirPlay"
          onPress={() => {
            onClose();
            void showAudioRoutePicker().catch(() => {});
          }}
        />
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  empty: { paddingHorizontal: GUTTER, paddingBottom: SPACE.lg },
});
