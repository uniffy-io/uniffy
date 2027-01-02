import { createContext, useContext } from "react";
import { useTheme } from "@shared/hooks/useTheme";

/**
 * The fill directly under some content. A control one step above its background stays visible
 * everywhere: a chip in `surface` reads on a page and vanishes in a sheet, which has that color.
 */
export type SurfaceLevel = "page" | "grouped" | "sheet" | "card" | "raised";

export const SurfaceLevelContext = createContext<SurfaceLevel>("page");

type Fills = {
  background: string;
  /** Chips, fields, segment tracks, quiet buttons. */
  control: string;
  /** A block of rows, which then is the level `groupLevel` for its own content. */
  group: string;
  groupLevel: SurfaceLevel;
  pressed: string;
};

export function useFills(): Fills {
  const T = useTheme();
  switch (useContext(SurfaceLevelContext)) {
    case "page":
      return {
        background: T.pageBg,
        control: T.surface,
        group: T.surface,
        groupLevel: "card",
        pressed: T.surfaceHover,
      };
    case "grouped":
      return {
        background: T.groupedBg,
        control: T.card,
        group: T.card,
        groupLevel: "card",
        pressed: T.surfaceHover,
      };
    case "sheet":
      return {
        background: T.sheet,
        control: T.surfaceHover,
        group: T.surfaceHover,
        groupLevel: "raised",
        pressed: T.surfaceHover,
      };
    case "card":
      return {
        background: T.card,
        control: T.surfaceHover,
        group: T.surfaceHover,
        groupLevel: "raised",
        pressed: T.surfaceHover,
      };
    case "raised":
      return {
        background: T.surfaceHover,
        control: T.surfaceHigh,
        group: T.surfaceHigh,
        groupLevel: "raised",
        pressed: T.surfaceHigh,
      };
  }
}
