import React, { useState } from "react";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import type { HeaderAction, HeaderMenuItem } from "@shared/components/screenHeaderTypes";
import { roleCanManage } from "@shared/permissions/contentRoles";
import { ShareSheet } from "@shared/permissions/ShareSheet";
import type { AccessModeName } from "@shared/permissions/permissionSerializer";
import type { ContentRole, ContentType } from "@uniffy/proto/common/v1/common_pb";

type Shared = {
  id: string;
  /** What the reader may do with it, as the page already knows. */
  userRole: ContentRole | number;
};

type ShareOptions = {
  /** Names the calendar of an event, whose sharing also reaches the event. */
  calendarLabel?: string;
  /** Modes this member may not pick; one already in effect still shows. */
  hiddenModes?: readonly AccessModeName[];
};

type ShareAction = {
  action: HeaderAction;
  menuItem: HeaderMenuItem;
  /** Render it once, anywhere in the screen. */
  sheet: React.ReactNode;
};

/** Opens the share sheet of any content from a header. */
export function useShareAction(
  contentType: ContentType,
  content: Shared | undefined,
  { calendarLabel, hiddenModes }: ShareOptions = {},
): ShareAction {
  const [open, setOpen] = useState(false);
  const contentId = content?.id;
  const role = content?.userRole;
  const item = {
    key: "share",
    label: role && !roleCanManage(role) ? "Who has access" : "Share",
    icon: HEADER_ICONS.share,
    disabled: !contentId,
    onPress: () => setOpen(true),
  };
  return {
    action: item,
    menuItem: item,
    sheet: contentId ? (
      <ShareSheet
        visible={open}
        onClose={() => setOpen(false)}
        contentType={contentType}
        contentId={contentId}
        calendarLabel={calendarLabel}
        hiddenModes={hiddenModes}
      />
    ) : null,
  };
}
