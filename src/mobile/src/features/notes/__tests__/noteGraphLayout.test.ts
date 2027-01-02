import { describe, expect, it } from "vitest";
import {
  clampZoom,
  fitView,
  labeledNodes,
  shortLabel,
  simulationTick,
} from "@features/notes/noteGraphLayout";
import type { SimNode } from "@features/notes/useNotesGraph";

function node(id: string, x: number, y: number, connections = 1): SimNode {
  return { id, label: `Note ${id}`, connections, x, y, vx: 0, vy: 0 };
}

const NOTHING_COVERED = { top: 0, right: 0, bottom: 0, left: 0 };

describe("fitView", () => {
  it("shows every node inside the free part of the frame", () => {
    const nodes = [node("a", -300, -100), node("b", 500, 700)];
    const frame = { width: 400, height: 800 };
    const covered = { top: 100, right: 50, bottom: 150, left: 50 };
    const view = fitView(nodes, frame, covered)!;
    for (const { x, y } of nodes) {
      const screenX = frame.width / 2 + view.x + x * view.zoom;
      const screenY = frame.height / 2 + view.y + y * view.zoom;
      expect(screenX).toBeGreaterThanOrEqual(covered.left - 0.001);
      expect(screenX).toBeLessThanOrEqual(frame.width - covered.right + 0.001);
      expect(screenY).toBeGreaterThanOrEqual(covered.top - 0.001);
      expect(screenY).toBeLessThanOrEqual(frame.height - covered.bottom + 0.001);
    }
  });

  it("does not blow up a single note, and waits for a frame", () => {
    const only = [node("a", 10, 20)];
    expect(fitView(only, { width: 400, height: 800 }, NOTHING_COVERED)!.zoom).toBeLessThan(2);
    expect(fitView(only, { width: 0, height: 0 }, NOTHING_COVERED)).toBeNull();
    expect(fitView([], { width: 400, height: 800 }, NOTHING_COVERED)).toBeNull();
  });
});

describe("labeledNodes", () => {
  const near = [node("a", 0, 0, 5), node("b", 60, 0, 2)];

  it("keeps the most linked of two names that would overlap", () => {
    expect([...labeledNodes(near, 0.5, null)]).toEqual(["a"]);
  });

  it("shows both once there is room", () => {
    expect(labeledNodes(near, 2, null)).toEqual(new Set(["a", "b"]));
  });

  it("names only the neighbours of a chosen note", () => {
    expect([...labeledNodes(near, 2, new Set(["b"]))]).toEqual(["b"]);
  });

  it("does not write over a dot", () => {
    const below = [node("a", 0, 0, 5), node("b", 0, 30, 1)];
    expect(labeledNodes(below, 1, null).has("a")).toBe(false);
  });
});

describe("simulationTick", () => {
  it("pushes notes apart and pulls linked ones together", () => {
    const apart = [node("a", -5, 0), node("b", 5, 0)];
    simulationTick(apart, []);
    expect(apart[1].x - apart[0].x).toBeGreaterThan(10);

    const linked = [node("a", -400, 0), node("b", 400, 0)];
    simulationTick(linked, [{ si: 0, ti: 1 }]);
    expect(linked[1].x - linked[0].x).toBeLessThan(800);
  });
});

it("keeps zoom in range and cuts long names", () => {
  expect(clampZoom(100)).toBe(5);
  expect(clampZoom(0)).toBe(0.15);
  expect(shortLabel("Mission")).toBe("Mission");
  expect(shortLabel("Interview questions for the platform team")).toHaveLength(22);
});
