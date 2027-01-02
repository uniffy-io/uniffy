import React, { useEffect, useRef, useState } from "react";
import { Keyboard, Platform, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import type { NativeSyntheticEvent, TextInputSelectionChangeEventData } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  At,
  Check,
  Code,
  PaperPlaneRight,
  Paperclip,
  Plus,
  Smiley,
  TextB,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { Chip } from "@shared/components/Chip";
import { GlassSurface } from "@shared/components/GlassSurface";
import { IconButton } from "@shared/components/IconButton";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { InsertSheet } from "@shared/editor/InsertSheet";
import type { PickedFile } from "@shared/files/pickFiles";
import { useTheme } from "@shared/hooks/useTheme";
import { focusField } from "@shared/lib/focusField";
import { DURATION, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";
import { ComposerAttachments } from "@features/chat/components/ComposerAttachments";
import { COMPOSER_MARGIN } from "@features/chat/components/ComposerCard";
import { COMPOSER_INPUT_ID } from "@features/chat/components/ConversationList";
import type { PendingAttachment } from "@features/chat/useComposerAttachments";

export type ComposerTools = {
  onEmoji: () => void;
  onMention: () => void;
  onAttach: (files: readonly PickedFile[]) => void;
  onWrap: (marker: string) => void;
};

/** The model an agent DM is talking to, and the way to change it. */
export type ComposerModel = {
  label: string;
  onPress: () => void;
  /** Keeps the composer open while the picker covers it. */
  pickerOpen?: boolean;
};

/** A choice for the next message only, off again after each send. */
export type ComposerSendOption = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
};

const RADIUS = 24;
const BUTTON = 36;
const PAD = 6;
// The field takes the full height of the bar, so a tap next to the text finds it as well.
const FIELD_PAD_Y = 8 + PAD;
const MAX_LINES = 6;

type ChatComposerProps = {
  inputRef?: React.RefObject<TextInput | null>;
  draft: string;
  onChangeDraft: (text: string) => void;
  onSelectionChange?: (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  placeholder: string;
  canSend: boolean;
  editing?: boolean;
  onSend: () => void;
  tools: ComposerTools;
  model?: ComposerModel;
  sendOption?: ComposerSendOption;
  attachments?: PendingAttachment[];
  onRemoveAttachment?: (localId: string) => void;
};

/**
 * Field of a conversation. At rest it is one row. The tools unfold under it and stay until they are
 * closed, so the sheet of a tool does not fold them away.
 */
export function ChatComposer({
  inputRef,
  draft,
  onChangeDraft,
  onSelectionChange,
  placeholder,
  canSend,
  editing = false,
  onSend,
  tools,
  model,
  sendOption,
  attachments = [],
  onRemoveAttachment,
}: ChatComposerProps) {
  const T = useTheme();
  const { fontScale } = useWindowDimensions();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [attaching, setAttaching] = useState(false);

  // Tapping the message list or the Android back key hides the keyboard without
  // always blurring the input, which would leave the composer open with a live
  // cursor. Blurring on hide keeps the two in step.
  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidHide", () => {
      setFocused(false);
      inputRef?.current?.blur();
    });
    return () => sub.remove();
  }, [inputRef]);

  // Opening the model picker blurs the input, so the keyboard has to be asked
  // back once the picker is gone. The chip is only reachable while composing.
  const pickerWasOpen = useRef(false);
  useEffect(() => {
    const open = !!model?.pickerOpen;
    if (pickerWasOpen.current && !open && inputRef) focusField(inputRef);
    pickerWasOpen.current = open;
  }, [model?.pickerOpen, inputRef]);

  const filled = !!draft.trim() || attachments.length > 0;
  // A choice already made has to stay visible and revocable, or the next tap would apply it silently.
  const composing =
    focused || toolsOpen || filled || editing || !!model?.pickerOpen || !!sendOption?.checked;

  return (
    <>
      <GlassSurface radius={RADIUS} interactive style={styles.card}>
        <SurfaceLevelContext.Provider value="raised">
          {attachments.length > 0 ? (
            <View style={styles.attachments}>
              <ComposerAttachments attachments={attachments} onRemove={onRemoveAttachment} />
            </View>
          ) : null}

          {composing && (model || sendOption) ? (
            <View style={styles.choices}>
              {sendOption ? (
                <Chip
                  label={sendOption.label}
                  icon={sendOption.checked ? Check : undefined}
                  selected={sendOption.checked}
                  onPress={() => sendOption.onChange(!sendOption.checked)}
                />
              ) : null}
              {model ? <Chip label={model.label} caret onPress={model.onPress} /> : null}
            </View>
          ) : null}

          <View style={styles.row}>
            <ToolsToggle open={toolsOpen} onPress={() => setToolsOpen((open) => !open)} />
            <TextInput
              ref={inputRef}
              nativeID={COMPOSER_INPUT_ID}
              value={draft}
              onChangeText={onChangeDraft}
              onSelectionChange={onSelectionChange}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={placeholder}
              placeholderTextColor={T.textFaint}
              selectionColor={T.accentText}
              style={[
                styles.field,
                {
                  color: T.text,
                  maxHeight: MAX_LINES * TYPE.body.lineHeight * fontScale + FIELD_PAD_Y * 2,
                },
              ]}
              multiline
              // A browser gives a text area two rows.
              {...(Platform.OS === "web" ? { rows: 1 } : null)}
            />
            {filled || editing ? (
              <IconButton
                icon={editing ? Check : PaperPlaneRight}
                label={editing ? "Save" : "Send"}
                kind="accent"
                size={BUTTON}
                iconSize={20}
                disabled={!canSend}
                onPress={onSend}
                style={styles.button}
                testID="composer-send"
              />
            ) : null}
          </View>

          {toolsOpen ? (
            <View style={styles.tools}>
              <Tool icon={Smiley} label="Emoji" onPress={tools.onEmoji} />
              <Tool icon={At} label="Add a reference" onPress={tools.onMention} />
              <Tool icon={Paperclip} label="Attach a file" onPress={() => setAttaching(true)} />
              <Tool icon={TextB} label="Bold" onPress={() => tools.onWrap("**")} />
              <Tool icon={Code} label="Code" onPress={() => tools.onWrap("`")} />
            </View>
          ) : null}
        </SurfaceLevelContext.Provider>
      </GlassSurface>
      <InsertSheet
        title="Attach"
        visible={attaching}
        onClose={() => setAttaching(false)}
        onPicked={tools.onAttach}
      />
    </>
  );
}

/** A plus that turns into a cross. */
function ToolsToggle({ open, onPress }: { open: boolean; onPress: () => void }) {
  const reducedMotion = useReducedMotion();
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.set(withTiming(open ? 1 : 0, { duration: reducedMotion ? 0 : DURATION.fast }));
  }, [open, reducedMotion, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get() * 45}deg` }] }));
  return (
    <Animated.View style={[styles.button, style]}>
      <IconButton
        icon={Plus}
        label={open ? "Hide tools" : "Show tools"}
        kind="soft"
        size={BUTTON}
        iconSize={20}
        onPress={onPress}
        accessibilityState={{ expanded: open }}
        testID="composer-tools"
      />
    </Animated.View>
  );
}

function Tool({
  icon,
  label,
  onPress,
}: {
  icon: PhosphorIcon;
  label: string;
  onPress: () => void;
}) {
  return <IconButton icon={icon} label={label} onPress={onPress} />;
}

const styles = StyleSheet.create({
  card: { marginHorizontal: COMPOSER_MARGIN, paddingHorizontal: PAD },
  attachments: { paddingTop: PAD },
  choices: { flexDirection: "row", gap: SPACE.sm, paddingTop: PAD },
  // Buttons stay at the lower edge while the text grows.
  row: { flexDirection: "row", alignItems: "flex-end", gap: PAD },
  field: {
    flex: 1,
    minWidth: 0,
    minHeight: BUTTON + PAD * 2,
    // No line height: iOS moves the text down in an input that has one.
    fontSize: TYPE.body.fontSize,
    paddingVertical: FIELD_PAD_Y,
    paddingHorizontal: PAD,
    textAlignVertical: "center",
    includeFontPadding: false,
  },
  button: { marginVertical: PAD },
  tools: {
    flexDirection: "row",
    marginTop: SPACE.xxs - PAD,
    marginLeft: -SPACE.xs,
    paddingBottom: PAD,
  },
});
