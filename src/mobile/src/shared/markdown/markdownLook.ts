import { createContext, useContext } from "react";
import type { MentionPlace } from "@shared/mentions/mentionLooks";
import { perPlatform } from "@theme/platform";
import { TYPE } from "@theme/typography";

/** `page` for text people read for a while: notes, descriptions. `message` for a transcript. */
export type Density = "page" | "message";

export type MarkdownLook = {
  density: Density;
  /** Words of a quote step back. */
  quoted: boolean;
  /** Set where a mention can be a card. */
  place?: MentionPlace;
};

export const MarkdownLookContext = createContext<MarkdownLook>({ density: "page", quoted: false });

export const useMarkdownLook = () => useContext(MarkdownLookContext);

/** Long text gets more air between its lines than a message. */
export const READING_LINE_HEIGHT: Record<Density, number> = {
  page: perPlatform({ ios: 26, android: 25 }),
  message: TYPE.body.lineHeight,
};

type Outline = {
  /** The text whose headings a contents block lists. */
  source: string;
  /** Missing where the page cannot scroll to a heading. */
  onPressHeading?: (index: number) => void;
};

export const OutlineContext = createContext<Outline>({ source: "" });

/** Ticks a box by its number among all boxes of the text. Null where a reader may not. */
export const TickContext = createContext<((index: number, checked: boolean) => void) | null>(null);
