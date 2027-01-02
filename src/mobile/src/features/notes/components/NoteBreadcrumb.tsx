import React from "react";
import { StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { CaretRight } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { breadcrumbHref } from "@features/notes/useNotesTree";
import type { Breadcrumb } from "@features/notes/useNotesTree";
import { perPlatform } from "@theme/platform";
import { GUTTER, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const SLOP = (perPlatform(TOUCH) - TYPE.subhead.lineHeight) / 2;

/** The folders a note is in, outermost first. */
export function NoteBreadcrumb({ crumbs }: { crumbs: Breadcrumb[] }) {
  const T = useTheme();
  if (crumbs.length === 0) return null;
  return (
    <View style={styles.row}>
      {crumbs.map((crumb, i) => (
        <React.Fragment key={crumb.id}>
          {i > 0 ? <CaretRight size={12} color={T.textDim} /> : null}
          <Touch
            onPress={() => router.push(breadcrumbHref(crumb) as any)}
            hitSlop={{ top: SLOP, bottom: SLOP }}
            accessibilityRole="link"
            style={styles.crumb}
          >
            <AppText variant="subhead" tone="secondary" numberOfLines={1}>
              {crumb.title}
            </AppText>
          </Touch>
        </React.Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    paddingHorizontal: GUTTER,
  },
  crumb: { flexShrink: 1 },
});
