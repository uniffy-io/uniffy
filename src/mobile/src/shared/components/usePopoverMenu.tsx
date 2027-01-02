import React, { useCallback, useRef, useState } from "react";
import type { View } from "react-native";
import { OverflowMenu } from "@shared/components/OverflowMenu";
import type { MenuAnchor } from "@shared/components/OverflowMenu";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";

/**
 * A menu next to a button inside the page, for example a chip that switches the view. Put `anchorRef` on
 * the button and render `menu` beside it. Menus of a header are native on iOS, so they go through
 * `ScreenHeader`.
 */
export function usePopoverMenu(sections: HeaderMenuSection[]) {
  const anchorRef = useRef<View>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const open = useCallback(() => {
    anchorRef.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
  }, []);
  return {
    anchorRef,
    open,
    isOpen: anchor !== null,
    menu: anchor ? (
      <OverflowMenu sections={sections} anchor={anchor} onClose={() => setAnchor(null)} />
    ) : null,
  };
}
