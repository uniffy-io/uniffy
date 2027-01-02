import React, { useImperativeHandle, useRef } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { TextInputProps } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { ArrowBendUpLeft, PaperPlaneRight, PencilSimple, Quotes, X } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { useFills } from "@shared/components/surfaceLevel";
import { useAutoFocus } from "@shared/hooks/useAutoFocus";
import { useTheme } from "@shared/hooks/useTheme";
import { useWindowInsets } from "@shared/navigation/windowInsets";
import { GUTTER, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const REST_HEIGHT = 48;
const SEND_SIZE = 36;
const SEND_INSET = (REST_HEIGHT - SEND_SIZE) / 2;
const INPUT_PAD = (REST_HEIGHT - TYPE.body.lineHeight) / 2;
const MAX_LINES = 6;

const CONTEXT = {
  reply: { Icon: ArrowBendUpLeft, leave: "Do not reply" },
  edit: { Icon: PencilSimple, leave: "Stop editing" },
  words: { Icon: Quotes, leave: "Comment on the whole page" },
};

type CommentComposerProps = {
  value: string;
  onChangeText: (text: string) => void;
  onSelectionChange: TextInputProps["onSelectionChange"];
  onSend: () => void;
  sending: boolean;
  /** The comment that is answered or edited, or the words a new one is about. */
  context: { kind: keyof typeof CONTEXT; label: string } | null;
  onCancelContext: () => void;
  /** The sheet opens with the keyboard. */
  autoFocus?: boolean;
  ref?: React.Ref<TextInput>;
};

/** Field at the end of the comments sheet. */
export function CommentComposer({
  value,
  onChangeText,
  onSelectionChange,
  onSend,
  sending,
  context,
  onCancelContext,
  autoFocus,
  ref,
}: CommentComposerProps) {
  const field = useRef<TextInput>(null);
  useImperativeHandle(ref, () => field.current as TextInput, []);
  const focusesItself = useAutoFocus(field, autoFocus);
  const T = useTheme();
  const fills = useFills();
  const insets = useWindowInsets();
  // The sheet already clears the keyboard; the composer's own safe-area padding
  // would then sit between the input and the keyboard as a gap, so it drops
  // while the keyboard is up.
  const keyboard = useReanimatedKeyboardAnimation();
  const pad = useAnimatedStyle(() => ({
    paddingBottom: -keyboard.height.value > 0 ? SPACE.sm : SPACE.sm + (insets.bottom || SPACE.xs),
  }));
  const about = context && CONTEXT[context.kind];

  return (
    <Animated.View style={[styles.dock, pad]}>
      <View style={[styles.card, { backgroundColor: fills.control }]}>
        {context && about ? (
          <View style={styles.context}>
            <about.Icon size={16} color={T.textDim} />
            <AppText
              variant="footnote"
              tone="secondary"
              weight="semibold"
              numberOfLines={1}
              style={styles.contextText}
            >
              {context.label}
            </AppText>
            <IconButton
              icon={X}
              iconSize={18}
              label={about.leave}
              tone="secondary"
              onPress={onCancelContext}
              style={styles.contextClose}
            />
          </View>
        ) : null}
        <View style={styles.row}>
          <TextInput
            ref={field}
            autoFocus={focusesItself}
            value={value}
            onChangeText={onChangeText}
            onSelectionChange={onSelectionChange}
            placeholder="Add a comment"
            placeholderTextColor={T.textFaint}
            selectionColor={T.accent}
            cursorColor={T.accentText}
            accessibilityLabel="Comment"
            multiline
            style={[styles.input, { color: T.text }]}
          />
          {value.trim() ? (
            <IconButton
              icon={PaperPlaneRight}
              label="Send"
              kind="accent"
              size={SEND_SIZE}
              disabled={sending}
              onPress={onSend}
              style={styles.send}
            />
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingHorizontal: SPACE.md, paddingTop: SPACE.sm },
  card: { borderRadius: REST_HEIGHT / 2, borderCurve: "continuous" },
  context: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingLeft: GUTTER,
    paddingRight: SPACE.xxs,
    paddingTop: SPACE.xs,
  },
  contextText: { flex: 1 },
  // The full target reaches over the first line of the field and the edge of the card.
  contextClose: { marginVertical: -SPACE.sm },
  row: { flexDirection: "row", alignItems: "flex-end" },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: REST_HEIGHT,
    maxHeight: TYPE.body.lineHeight * MAX_LINES + INPUT_PAD * 2,
    paddingHorizontal: GUTTER,
    paddingTop: INPUT_PAD,
    paddingBottom: INPUT_PAD,
    fontSize: TYPE.body.fontSize,
    textAlignVertical: "center",
  },
  send: { marginRight: SEND_INSET, marginBottom: SEND_INSET },
});
