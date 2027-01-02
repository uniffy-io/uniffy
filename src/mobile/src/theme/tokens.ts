export const SPACE = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

/** Page margin of every screen. */
export const GUTTER = SPACE.lg;

export const RADIUS = {
  chip: 999,
  field: { ios: 14, android: 12 },
  card: { ios: 22, android: 16 },
  /** A block of a text: code, a table, a picture, a card. */
  block: 12,
  tile: 10,
  sheet: 28,
  menu: 16,
  bubble: 18,
  bubbleTail: 6,
} as const;

/** Smallest target a finger can hit. A smaller drawing makes up the rest with hitSlop. */
export const TOUCH = { ios: 44, android: 48 } as const;

export const DURATION = { fast: 120, base: 200, slow: 320 } as const;

/** Reanimated assumes a mass of 4, which turns these values into a wobble. */
export const SPRING = {
  snap: { mass: 1, damping: 26, stiffness: 220 },
  rise: { mass: 1, damping: 24, stiffness: 190 },
} as const;
