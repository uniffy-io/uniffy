import React, { useEffect } from "react";
import { AccessibilityInfo } from "react-native";
import { LockSimple } from "phosphor-react-native";
import { StateMessage } from "@shared/components/EmptyState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";

const TITLE = "Access lost";
const TEXT = "This item was deleted or is no longer shared with you.";

/**
 * Takes the place of a whole page once its person may not see the item any more. Nothing of the item
 * stays, its name included, and the header leads back.
 */
export function AccessLost({ page }: { page: string }) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${TITLE}. ${TEXT}`);
  }, []);
  return (
    <Screen header={<ScreenHeader title={page} />}>
      <ScreenScroll
        state="error"
        error={<StateMessage icon={LockSimple} title={TITLE} text={TEXT} actionKind="secondary" />}
      />
    </Screen>
  );
}
