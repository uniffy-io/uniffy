/** The list without the id when it is in there, with it otherwise. */
export function toggled(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((kept) => kept !== id) : [...ids, id];
}
