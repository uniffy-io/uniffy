/** Width of a cell in a wrapped row. A hair less than its share, or rounding moves the last one down. */
export function columnWidth(columns: number): `${number}%` {
  return `${Math.floor(10_000 / columns - 1) / 100}%`;
}
