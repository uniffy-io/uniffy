import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { ScreenStateContext, createScreenState } from "@shared/components/screenState";
import type { ScreenBackground } from "@shared/components/screenState";
import { SurfaceLevelContext, useFills } from "@shared/components/surfaceLevel";

type ScreenProps = {
  /** A `ScreenHeader`. It draws nothing here, it sets the header of the navigator. */
  header?: React.ReactNode;
  /** `grouped` for settings and forms, where blocks of rows sit on a tinted page. */
  background?: ScreenBackground;
  children: React.ReactNode;
};

/**
 * Root of every screen. A `ScreenScroll` or `ScreenList` comes first in it, since iOS looks for
 * the scroll view there to collapse a large title and to fade content under the header.
 */
export function Screen({ header, background = "plain", children }: ScreenProps) {
  const [state] = useState(() => createScreenState(background));
  return (
    <ScreenStateContext.Provider value={state}>
      <SurfaceLevelContext.Provider value={background === "grouped" ? "grouped" : "page"}>
        <ScreenFill>
          {header}
          {children}
        </ScreenFill>
      </SurfaceLevelContext.Provider>
    </ScreenStateContext.Provider>
  );
}

function ScreenFill({ children }: { children: React.ReactNode }) {
  const { background } = useFills();
  return <View style={[styles.fill, { backgroundColor: background }]}>{children}</View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
