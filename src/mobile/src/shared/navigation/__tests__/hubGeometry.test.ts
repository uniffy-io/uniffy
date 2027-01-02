import { describe, expect, it } from "vitest";
import {
  CELL_SIZE,
  LENS_SIZE,
  STEP_DEG,
  STEP_DRAG,
  dialFor,
  isOnDial,
  nearestStop,
  onRim,
  resist,
  stopAt,
} from "@shared/navigation/hubGeometry";

const STOPS = 5;
const CENTER = 2;

// Width, height of the bar with its gap, and the height the wheel should take.
const PHONES = [
  { name: "402 by 874", width: 402, bar: 74, top: 224 },
  { name: "440 by 956", width: 440, bar: 74, top: 224 },
  { name: "375 by 667", width: 375, bar: 64, top: 214 },
  { name: "Android 412 by 915", width: 412, bar: 88, top: 238 },
  { name: "Android 360 by 800", width: 360, bar: 88, top: 238 },
];

describe.each(PHONES)("the wheel on $name", ({ width, bar, top }) => {
  const dial = dialFor(width, bar);

  it("takes the lower quarter of the screen", () => {
    expect(Math.round(dial.top)).toBe(top);
  });

  it("shows all stops on the screen and above the bar", () => {
    for (let stop = 0; stop < STOPS; stop++) {
      const { x, y } = onRim(stop - CENTER, dial.radius);
      const center = width / 2 + x;
      expect(center - CELL_SIZE / 2).toBeGreaterThanOrEqual(12);
      expect(center + CELL_SIZE / 2).toBeLessThanOrEqual(width - 12);
      expect(dial.lens - y - CELL_SIZE / 2).toBeGreaterThan(bar);
    }
  });

  it("keeps the lens and the icons inside its edge", () => {
    const largest = Math.max(LENS_SIZE, CELL_SIZE);
    expect(dial.edge - dial.radius).toBeGreaterThanOrEqual(largest / 2 + 8);
  });

  it("keeps neighbours apart", () => {
    const next = onRim(1, dial.radius);
    expect(Math.hypot(next.x, next.y)).toBeGreaterThan(CELL_SIZE + 8);
  });
});

describe("a tap on the wheel", () => {
  const dial = dialFor(402, 74);

  it("finds the stop under the finger", () => {
    expect(stopAt(0, 0, CENTER, dial, STOPS)).toBe(CENTER);
    for (let stop = 0; stop < STOPS; stop++) {
      const { x, y } = onRim(stop - CENTER, dial.radius);
      expect(stopAt(x + 20, y - 20, CENTER, dial, STOPS)).toBe(stop);
    }
  });

  it("follows the turn of the wheel", () => {
    expect(stopAt(0, 0, 0, dial, STOPS)).toBe(0);
    expect(stopAt(onRim(1, dial.radius).x, onRim(1, dial.radius).y, 3, dial, STOPS)).toBe(4);
  });

  it("tells the empty dial from the page around it", () => {
    expect(stopAt(0, 70, CENTER, dial, STOPS)).toBe(-1);
    expect(isOnDial(0, 70, dial)).toBe(true);
    expect(isOnDial(0, -43, dial)).toBe(true);
    expect(isOnDial(0, -48, dial)).toBe(false);
    expect(isOnDial(-190, 0, dial)).toBe(false);
  });
});

describe("turning", () => {
  it("moves the rim as far as the finger", () => {
    const arc = (STEP_DEG * Math.PI * dialFor(402, 74).radius) / 180;
    expect(Math.abs(arc - STEP_DRAG)).toBeLessThan(2);
  });

  it("stays inside the stops", () => {
    expect(nearestStop(-0.8, STOPS)).toBe(0);
    expect(nearestStop(1.4, STOPS)).toBe(1);
    expect(nearestStop(1.6, STOPS)).toBe(2);
    expect(nearestStop(9, STOPS)).toBe(4);
  });

  it("gives way past both ends by a quarter", () => {
    expect(resist(-1, STOPS)).toBe(-0.25);
    expect(resist(5, STOPS)).toBe(4.25);
    expect(resist(2.5, STOPS)).toBe(2.5);
  });
});
