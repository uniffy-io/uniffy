/** Where the line of a place begins. Before the first letter, `lastIndexOf` would find a line break at it. */
export function lineStartOf(text: string, at: number): number {
  return at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
}
