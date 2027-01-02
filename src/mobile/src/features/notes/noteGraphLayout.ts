import type { SimNode } from "@features/notes/useNotesGraph";

export type LinkPair = { si: number; ti: number };
type GraphView = { x: number; y: number; zoom: number };
type Frame = { width: number; height: number };
type Edges = { top: number; right: number; bottom: number; left: number };

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 5;
export const LABEL_SIZE = 13;
export const LABEL_GAP = 4;

const NODE_BASE_RADIUS = 7;
const NODE_MAX_BONUS = 8;

const REPULSION = 2800;
const SPRING_LENGTH = 110;
const SPRING_K = 0.1;
const CENTER_K = 0.022;
const DAMPING = 0.76;

const LABEL_CHARS = 22;
// Average width of a letter in parts of the font size.
const LETTER = 0.54;
const LABEL_LINE = 17;
const LABEL_MARGIN = 6;
// A handful of notes would otherwise fill the screen with huge dots.
const MAX_FIT_ZOOM = 1.8;

export function clampZoom(zoom: number): number {
  "worklet";
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/** In layout units. A dot grows slower than the distance to its neighbours, so zooming in opens gaps. */
export function dotRadius(connections: number, zoom: number): number {
  return (NODE_BASE_RADIUS + Math.min(connections * 0.9, NODE_MAX_BONUS)) / Math.sqrt(zoom);
}

export function shortLabel(label: string): string {
  return label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1).trimEnd()}\u2026` : label;
}

/** Moves every node one step: nodes repel, links pull, the center holds all of them. */
export function simulationTick(nodes: SimNode[], links: LinkPair[]): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 0.001) continue;
      const d = Math.sqrt(d2);
      const f = REPULSION / d2;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      nodes[i].vx += fx;
      nodes[i].vy += fy;
      nodes[j].vx -= fx;
      nodes[j].vy -= fy;
    }
  }

  for (const { si, ti } of links) {
    const dx = nodes[ti].x - nodes[si].x;
    const dy = nodes[ti].y - nodes[si].y;
    const d = Math.max(Math.sqrt(dx * dx + dy * dy), 0.01);
    const f = SPRING_K * (d - SPRING_LENGTH);
    const fx = (dx / d) * f;
    const fy = (dy / d) * f;
    nodes[si].vx += fx;
    nodes[si].vy += fy;
    nodes[ti].vx -= fx;
    nodes[ti].vy -= fy;
  }

  for (const node of nodes) {
    node.vx -= node.x * CENTER_K;
    node.vy -= node.y * CENTER_K;
    node.vx *= DAMPING;
    node.vy *= DAMPING;
    node.x += node.vx;
    node.y += node.vy;
  }
}

/** The view that shows every node inside the free part of the frame. Offsets are from its center. */
export function fitView(nodes: SimNode[], frame: Frame, covered: Edges): GraphView | null {
  if (nodes.length === 0 || frame.width === 0 || frame.height === 0) return null;
  const xs = nodes.map((node) => node.x);
  const ys = nodes.map((node) => node.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const freeWidth = Math.max(1, frame.width - covered.left - covered.right);
  const freeHeight = Math.max(1, frame.height - covered.top - covered.bottom);
  const zoom = clampZoom(
    Math.min(freeWidth / (right - left || 1), freeHeight / (bottom - top || 1), MAX_FIT_ZOOM),
  );
  return {
    x: (covered.left - covered.right) / 2 - ((left + right) / 2) * zoom,
    y: (covered.top - covered.bottom) / 2 - ((top + bottom) / 2) * zoom,
    zoom,
  };
}

type Box = { left: number; right: number; top: number; bottom: number };

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Nodes whose name fits at this zoom without touching another name or a dot. Names keep their size
 * on the screen, so more of them fit the closer one looks. The most linked notes go first.
 */
export function labeledNodes(
  nodes: SimNode[],
  zoom: number,
  focused: ReadonlySet<string> | null,
): Set<string> {
  const dots: Box[] = nodes.map((node) => {
    const r = dotRadius(node.connections, zoom) * zoom;
    const x = node.x * zoom;
    const y = node.y * zoom;
    return { left: x - r, right: x + r, top: y - r, bottom: y + r };
  });
  const order = nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => !focused || focused.has(node.id))
    .sort((a, b) => b.node.connections - a.node.connections);

  const placed: Box[] = [];
  const shown = new Set<string>();
  for (const { node, index } of order) {
    const half = (shortLabel(node.label).length * LABEL_SIZE * LETTER + LABEL_MARGIN) / 2;
    const x = node.x * zoom;
    const top = dots[index].bottom + LABEL_GAP;
    const box = { left: x - half, right: x + half, top, bottom: top + LABEL_LINE };
    const blocked =
      placed.some((other) => overlaps(box, other)) ||
      dots.some((dot, other) => other !== index && overlaps(box, dot));
    if (blocked) continue;
    placed.push(box);
    shown.add(node.id);
  }
  return shown;
}
