import React, { useLayoutEffect, useMemo, useState } from "react";
import { Stack, router } from "expo-router";
import type { ScreenHeaderProps } from "@shared/components/screenHeaderTypes";
import { useScreenState } from "@shared/components/screenState";
import type { ScreenState } from "@shared/components/screenState";
import { TopAppBar } from "@shared/components/TopAppBar";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";

/**
 * Header of a screen. It draws nothing itself, it sets the header of the navigator: a Material app
 * bar here, the native bar on iOS.
 */
export function ScreenHeader(props: ScreenHeaderProps) {
  const screen = useScreenState();
  const { title } = props;
  // The bar reads its content from a store. Passing it through the options would render the whole
  // navigator again on every letter typed into a search field.
  const [content] = useState(() => createValueStore(props));
  useLayoutEffect(() => {
    content.set(props);
  });
  const options = useMemo(
    () => ({
      title,
      headerShown: true,
      headerTransparent: false,
      header: () => <ConnectedBar content={content} screen={screen} />,
    }),
    [content, screen, title],
  );
  return <Stack.Screen options={options} />;
}

function ConnectedBar({
  content,
  screen,
}: {
  content: ValueStore<ScreenHeaderProps>;
  screen: ScreenState;
}) {
  const { titleOnScroll, onBack, ...bar } = useStoreValue(content);
  const scrolled = useStoreValue(screen.scrolled);
  const titlePassed = useStoreValue(screen.titlePassed);
  return (
    <TopAppBar
      {...bar}
      navigation={
        bar.variant === "root" && !onBack
          ? undefined
          : { kind: "back", onPress: onBack ?? router.back }
      }
      titleVisible={!titleOnScroll || titlePassed}
      scrolled={scrolled}
      background={screen.background}
    />
  );
}
