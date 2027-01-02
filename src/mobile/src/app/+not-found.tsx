import React from "react";
import { Compass } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { openRoute } from "@shared/navigation/openRoute";

export default function NotFoundScreen() {
  return (
    <Screen header={<ScreenHeader title="Not found" />}>
      <ScreenScroll>
        <EmptyState
          icon={Compass}
          title="This page does not exist"
          text="The link may be old, or the content was removed."
          action={{ label: "Go to Home", onPress: () => openRoute("/") }}
        />
      </ScreenScroll>
    </Screen>
  );
}
