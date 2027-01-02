import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { Article, ArrowClockwise, Key, TextAlignLeft } from "phosphor-react-native";
import type { MentionDisplay } from "@core/providers/ThemeContext";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { Avatar } from "@shared/components/Avatar";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { referenceLinkItem } from "@shared/components/menuItems";
import { idFromUrn, urnTypeOf } from "@shared/lib/contentTypes";
import {
  accessStep,
  mentionDetails,
  mentionName,
  mentionRoute,
} from "@shared/mentions/mentionFacts";
import { mentionIcon } from "@shared/mentions/mentionIcon";
import { chooseMentionLook } from "@shared/mentions/mentionLooks";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import type { MentionState } from "@shared/mentions/mentionState";
import { mentionStates, useMentionState } from "@shared/mentions/mentionStore";
import { useMentionClock } from "@shared/mentions/useMentionClock";
import { openRoute } from "@shared/navigation/openRoute";
import { useRequestAccess } from "@shared/permissions/useRequestAccess";
import { usePresences } from "@shared/presence/usePresence";

export type MentionTarget = { urn: string; label: string };

/** Where a mention stands that can change between text and card, and how it looks there. */
type MentionSpot = { place: MentionPlace; look: MentionDisplay };

type OpenMentionSheet = (target: MentionTarget & Partial<MentionSpot>) => void;

const AVATAR = 40;
const DETAIL_LINES = 4;

const MentionSheetContext = createContext<OpenMentionSheet>(() => {});

/** Opens the sheet with the facts of a reference. */
export function useMentionSheet(): OpenMentionSheet {
  return useContext(MentionSheetContext);
}

/**
 * Gives the mentions below it their sheet. A sheet that shows mentions needs one of its own inside,
 * since a sheet can only open on top of the one it is rendered in.
 */
export function MentionSheetScope({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<Parameters<OpenMentionSheet>[0] | null>(null);
  const [visible, setVisible] = useState(false);
  const open = useCallback<OpenMentionSheet>((next) => {
    setTarget(next);
    setVisible(true);
  }, []);
  const leaveSheet = useLeaveSheet();
  return (
    <MentionSheetContext.Provider value={open}>
      {children}
      {target ? (
        <MentionSheet
          {...target}
          visible={visible}
          onClose={() => setVisible(false)}
          onOpen={(route) => leaveSheet(() => openRoute(route))}
        />
      ) : null}
    </MentionSheetContext.Provider>
  );
}

function MentionSheet({
  urn,
  label,
  place,
  look,
  visible,
  onClose,
  onOpen,
}: Parameters<OpenMentionSheet>[0] & {
  visible: boolean;
  onClose: () => void;
  onOpen: (route: string) => void;
}) {
  const state = useMentionState(urn);
  const now = useMentionClock(urn, state);
  const requestAccess = useRequestAccess();
  const route = mentionRoute(urn, state);
  const name = mentionName(urn, label, state);

  const actions: ActionItem[] = [];
  if (route) {
    actions.push({ icon: HEADER_ICONS.open, label: "Open", onPress: () => onOpen(route) });
  }
  if (place && look) {
    const other = look === "card" ? "text" : "card";
    actions.push({
      icon: other === "card" ? Article : TextAlignLeft,
      label: `Show as ${other}`,
      onPress: () => chooseMentionLook(place, urn, other),
    });
  }
  if (state?.availability === "restricted" && state.canRequestAccess) {
    actions.push(accessAction(state, requestAccess.isPending, () => requestAccess.mutate(urn)));
  }
  if (state?.availability === "unavailable") {
    actions.push({
      icon: ArrowClockwise,
      label: "Try again",
      keepOpen: true,
      onPress: () => mentionStates.askAbout(urn),
    });
  }
  if (state?.availability !== "deleted") actions.push(referenceLinkItem(urn));

  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title={name}
      subtitle={mentionDetails(urn, state, now).join("\n")}
      subtitleLines={DETAIL_LINES}
      icon={mentionIcon(urn, state)}
      leading={urnTypeOf(urn) === "USER" ? <Person urn={urn} name={name} state={state} /> : null}
      actions={actions}
    />
  );
}

function accessAction(state: MentionState, sending: boolean, onPress: () => void): ActionItem {
  const { label, asks } = accessStep(state, Date.now());
  return {
    key: "request-access",
    icon: Key,
    label,
    disabled: sending || !asks,
    keepOpen: true,
    onPress,
  };
}

function Person({
  urn,
  name,
  state,
}: {
  urn: string;
  name: string;
  state: MentionState | undefined;
}) {
  const id = idFromUrn(urn);
  const ids = useMemo(() => [id], [id]);
  const presence = usePresences(ids)[id];
  return <Avatar name={name} avatarUrl={state?.avatarUrl} size={AVATAR} presence={presence} />;
}
