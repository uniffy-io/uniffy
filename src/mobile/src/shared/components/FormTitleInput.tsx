import React from "react";
import { StyleSheet, View } from "react-native";
import type { TextInput } from "react-native";
import { TitleInput } from "@shared/components/TitleInput";
import { focusField } from "@shared/lib/focusField";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { FONT, TYPE } from "@theme/typography";

const PADDING = (perPlatform(TOUCH) - TYPE.title2.lineHeight) / 2;

/** The name of what a form creates. It stands on the page like a heading, without a box. */
export function FormTitleInput({
  next,
  ...input
}: Omit<React.ComponentProps<typeof TitleInput>, "style"> & {
  /** The text of the form, where Enter goes on. Without one it closes the keyboard. */
  next?: React.RefObject<TextInput | null>;
}) {
  return (
    <View style={styles.place}>
      <TitleInput
        {...input}
        {...(next && {
          returnKeyType: "next",
          submitBehavior: "submit",
          onSubmitEditing: () => focusField(next),
        })}
        style={styles.text}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  place: { marginTop: SPACE.sm - PADDING, marginBottom: -PADDING },
  text: {
    fontSize: TYPE.title2.fontSize,
    fontWeight: FONT.semibold,
    paddingHorizontal: GUTTER,
    // As high as a finger needs, and the text stays where a padding of 8 would put it.
    paddingVertical: PADDING,
    textAlignVertical: "center",
  },
});
