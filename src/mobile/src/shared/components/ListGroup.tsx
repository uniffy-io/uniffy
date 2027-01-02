import React, { useContext } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Rows } from "@shared/components/Rows";
import { SectionHeader } from "@shared/components/SectionHeader";
import type { SectionHeaderProps } from "@shared/components/SectionHeader";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

type ListGroupProps = {
  title?: string;
  count?: number;
  /** A text button at the end of the title, such as Edit. */
  action?: SectionHeaderProps["action"];
  /** Explains the group under it. */
  footer?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** A block of rows for settings, forms and facts about one item. Lists of content have none. */
export function ListGroup({
  title,
  count,
  action,
  footer,
  children,
  style,
  testID,
}: ListGroupProps) {
  const fills = useFills();
  // Next to lists without a card, titles share the page margin. A page of cards only has them over
  // the text of its rows, as the settings of a phone do.
  const inset = useContext(SurfaceLevelContext) === "grouped";
  return (
    <View style={[styles.wrap, style]} testID={testID}>
      {title ? (
        <View style={!inset && styles.atMargin}>
          <SectionHeader title={title} count={count} action={action} />
        </View>
      ) : null}
      <View style={[styles.group, { backgroundColor: fills.group }]}>
        <SurfaceLevelContext.Provider value={fills.groupLevel}>
          <Rows>{children}</Rows>
        </SurfaceLevelContext.Provider>
      </View>
      {footer ? (
        <AppText
          variant="footnote"
          tone="secondary"
          style={[styles.footer, inset && styles.footerInset]}
        >
          {footer}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: GUTTER },
  group: { borderRadius: perPlatform(RADIUS.card), borderCurve: "continuous", overflow: "hidden" },
  atMargin: { marginHorizontal: -GUTTER },
  footer: { marginTop: SPACE.sm },
  footerInset: { marginHorizontal: GUTTER },
});
