import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { CaretDown, CaretUp } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";
import { MONO, TYPE } from "@theme/typography";

// Expanded payloads render fully inline and scroll with the conversation: a
// nested ScrollView never receives scroll gestures inside the inverted chat
// list on Android. The cap keeps a giant payload from bloating the list.
const MONO_CHAR_LIMIT = 20000;

const HEAD_HEIGHT = 40;
const HEAD_SLOP = (perPlatform(TOUCH) - HEAD_HEIGHT) / 2;

type AgentPaneProps = {
  icon?: PhosphorIcon;
  iconTone?: "secondary" | "danger" | "success" | "warning";
  /** In place of the icon, for example a spinner. */
  leading?: React.ReactNode;
  title: string;
  titleLines?: number;
  note?: string;
  open?: boolean;
  /** Without it the pane has nothing to unfold. */
  onToggle?: () => void;
  children?: React.ReactNode;
};

/**
 * What an agent did besides answering: its thoughts, its tools, an error. One quiet block for all
 * of them, folded to a line, with its content inside of the same block.
 */
export function AgentPane({
  icon: Icon,
  iconTone = "secondary",
  leading,
  title,
  titleLines = 1,
  note,
  open = false,
  onToggle,
  children,
}: AgentPaneProps) {
  const T = useTheme();
  const fills = useFills();
  const ink = { secondary: T.textDim, danger: T.red, success: T.green, warning: T.yellow }[
    iconTone
  ];
  return (
    <View style={[styles.pane, open && styles.paneOpen, { backgroundColor: fills.group }]}>
      <Touch
        style={styles.head}
        onPress={onToggle}
        disabled={!onToggle}
        hitSlop={{ top: HEAD_SLOP, bottom: HEAD_SLOP }}
        accessibilityState={onToggle ? { expanded: open } : undefined}
      >
        {leading ?? (Icon ? <Icon size={18} color={ink} weight="fill" /> : null)}
        <AppText
          variant="subhead"
          weight="semibold"
          numberOfLines={titleLines}
          style={styles.title}
        >
          {title}
        </AppText>
        {note ? (
          <AppText variant="footnote" tone="secondary" numberOfLines={1}>
            {note}
          </AppText>
        ) : null}
        {onToggle ? <DetailsCaret open={open} /> : null}
      </Touch>
      {children ? (
        <SurfaceLevelContext.Provider value={fills.groupLevel}>
          <View style={styles.body}>{children}</View>
        </SurfaceLevelContext.Provider>
      ) : null}
    </View>
  );
}

export function DetailsCaret({ open }: { open: boolean }) {
  const T = useTheme();
  const Caret = open ? CaretUp : CaretDown;
  return (
    <View>
      <Caret size={16} color={T.textDim} />
    </View>
  );
}

export function MonoBlock({ text }: { text: string }) {
  const T = useTheme();
  const truncated = text.length > MONO_CHAR_LIMIT;
  return (
    <View>
      <Text style={[styles.mono, { color: T.textDim }]}>
        {truncated ? text.slice(0, MONO_CHAR_LIMIT) : text}
      </Text>
      {truncated ? (
        <AppText variant="footnote" tone="secondary">
          The rest is cut.
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Folded it hugs its title, so a run of them does not look like a stack of buttons.
  pane: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderRadius: 16,
    borderCurve: "continuous",
    marginTop: SPACE.xs,
    marginBottom: SPACE.sm,
  },
  paneOpen: { alignSelf: "stretch" },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: HEAD_HEIGHT,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
  },
  title: { flexShrink: 1 },
  body: { paddingHorizontal: SPACE.md, paddingBottom: SPACE.md, gap: SPACE.md },
  mono: { fontFamily: MONO, fontSize: TYPE.footnote.fontSize, lineHeight: 19 },
});
