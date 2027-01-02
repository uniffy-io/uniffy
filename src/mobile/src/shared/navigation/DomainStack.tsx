import React from "react";
import { Stack } from "expo-router";
import { useTheme } from "@shared/hooks/useTheme";
import { HUB_DOMAINS } from "@shared/navigation/domains";
import { headerOptions } from "@shared/navigation/screenOptions";
import { FIRST_SCREENS, PAGE_TITLES } from "@shared/navigation/tabRoutes";
import type { TabName } from "@shared/navigation/tabRoutes";

/** Tabs that start without the large title of iOS. */
const COMPACT: ReadonlySet<TabName> = new Set<TabName>(["(home)", "(calendar)"]);

/** Stack of one tab. Every page of the app can be in each of them, over the first screen of the tab. */
export function DomainStack({ tab }: { tab: TabName }) {
  const T = useTheme();
  const title = HUB_DOMAINS.find((domain) => domain.tab === tab)?.label ?? "Home";
  return (
    <Stack
      screenOptions={{
        ...headerOptions({ isDark: T.isDark }),
        title: "",
        contentStyle: { backgroundColor: T.pageBg },
      }}
    >
      <Stack.Screen
        name={FIRST_SCREENS[tab]}
        options={{
          ...headerOptions({ isDark: T.isDark, variant: "root" }),
          ...(COMPACT.has(tab) ? { headerLargeTitleEnabled: false } : null),
          title,
        }}
      />
      {Object.entries(PAGE_TITLES).map(([name, pageTitle]) => (
        <Stack.Screen
          key={name}
          name={name}
          options={{ title: pageTitle, animation: name === "search/index" ? "fade" : undefined }}
        />
      ))}
    </Stack>
  );
}
