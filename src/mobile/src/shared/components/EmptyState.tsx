import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

type StateAction = { label: string; onPress: () => void; icon?: PhosphorIcon; busy?: boolean };

type EmptyStateProps = {
  icon?: PhosphorIcon;
  title: string;
  text?: string;
  action?: StateAction;
  secondaryAction?: StateAction;
};

/** Says that there is nothing here yet, and offers the way to change that. */
export function EmptyState(props: EmptyStateProps) {
  return <StateMessage {...props} actionKind="primary" />;
}

/** Layout shared by the empty and the error state. */
export function StateMessage({
  icon: Icon,
  title,
  text,
  action,
  secondaryAction,
  actionKind,
}: EmptyStateProps & { actionKind: "primary" | "secondary" }) {
  const T = useTheme();
  const fills = useFills();
  return (
    <View style={styles.wrap}>
      {Icon ? (
        <View style={[styles.icon, { backgroundColor: fills.control }]}>
          <Icon size={30} color={T.textDim} />
        </View>
      ) : null}
      <AppText variant="title3" style={styles.centered} accessibilityRole="header">
        {title}
      </AppText>
      {text ? (
        <AppText variant="callout" tone="secondary" style={styles.centered}>
          {text}
        </AppText>
      ) : null}
      {action || secondaryAction ? (
        <View style={styles.actions}>
          {action ? <Button {...action} kind={actionKind} /> : null}
          {secondaryAction ? <Button {...secondaryAction} kind="plain" /> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.xxxl,
    paddingTop: SPACE.xxxl,
    // The eye places the middle of a screen above its real one.
    paddingBottom: 72,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: SPACE.sm,
  },
  centered: { textAlign: "center", maxWidth: 320 },
  actions: { marginTop: SPACE.lg, gap: SPACE.sm, alignItems: "center" },
});
