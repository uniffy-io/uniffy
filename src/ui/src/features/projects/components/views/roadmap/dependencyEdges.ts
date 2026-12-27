export interface DependencyBar {
  id: string;
  key: string;
  groupKey: string | null;
  blockedByTaskIds: string[];
  row: number;
  left: number;
  width: number;
}

export interface DependencyEdge {
  key: string;
  from: DependencyBar;
  to: DependencyBar;
}

/** One edge per blocker a bar waits on, drawn from the blocker's bar in the same group if it has one. */
export function dependencyEdges(bars: readonly DependencyBar[]): DependencyEdge[] {
  const occurrences = new Map<string, DependencyBar[]>();
  for (const bar of bars) {
    const known = occurrences.get(bar.id);
    if (known) known.push(bar);
    else occurrences.set(bar.id, [bar]);
  }
  return bars.flatMap((to) =>
    to.blockedByTaskIds.flatMap((blockerId) => {
      const candidates = occurrences.get(blockerId);
      const from = candidates?.find((bar) => bar.groupKey === to.groupKey) ?? candidates?.[0];
      return from ? [{ key: JSON.stringify([from.key, to.key]), from, to }] : [];
    }),
  );
}
