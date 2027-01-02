/** Angle between two stops of the wheel. */
export const STEP_DEG = 24;
/** Finger travel for one stop. It equals the arc between two stops, so the rim keeps to the finger. */
export const STEP_DRAG = 84;
export const LENS_SIZE = 64;
export const CELL_SIZE = 64;

const DESIGN_WIDTH = 402;
const ICON_RADIUS = 202;
// Not scaled: the lens has to fit into it on every phone.
const RIM = 44;
const LENS_ABOVE_BAR = 106;
// Past an end the wheel gives way by this part of the travel.
const GIVE = 0.25;

export type Dial = {
  /** From the center of the wheel to the icons. */
  radius: number;
  /** From the center of the wheel to its outer edge. */
  edge: number;
  /** Height of the lens center above the bottom of the screen. */
  lens: number;
  /** Height of the top edge above the bottom of the screen. */
  top: number;
};

export function dialFor(width: number, barBlock: number): Dial {
  const scale = Math.min(Math.max(width / DESIGN_WIDTH, 0.88), 1.1);
  const radius = ICON_RADIUS * scale;
  const edge = radius + RIM;
  const lens = barBlock + LENS_ABOVE_BAR;
  return { radius, edge, lens, top: lens + RIM };
}

/** Where an icon is, measured from the lens: right and down. `steps` counts stops to the right. */
export function onRim(steps: number, radius: number): { x: number; y: number } {
  "worklet";
  const angle = (steps * STEP_DEG * Math.PI) / 180;
  return { x: radius * Math.sin(angle), y: radius * (1 - Math.cos(angle)) };
}

/** The stop whose cell holds a point, -1 for none. The point counts from the lens, right and down. */
export function stopAt(x: number, y: number, turn: number, dial: Dial, stops: number): number {
  "worklet";
  const reach = CELL_SIZE / 2 + 4;
  for (let stop = 0; stop < stops; stop++) {
    const place = onRim(stop - turn, dial.radius);
    if (Math.abs(x - place.x) <= reach && Math.abs(y - place.y) <= reach) return stop;
  }
  return -1;
}

export function isOnDial(x: number, y: number, dial: Dial): boolean {
  "worklet";
  return Math.hypot(x, y - dial.radius) <= dial.edge;
}

export function nearestStop(turn: number, stops: number): number {
  "worklet";
  return Math.min(Math.max(Math.round(turn), 0), stops - 1);
}

/** The wheel does not go around. Past the first and the last stop it resists. */
export function resist(turn: number, stops: number): number {
  "worklet";
  const last = stops - 1;
  if (turn < 0) return turn * GIVE;
  return turn > last ? last + (turn - last) * GIVE : turn;
}
