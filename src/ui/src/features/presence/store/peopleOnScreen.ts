/** Whose presence mounted components show right now. */

const shownBy = new Map<string, number>();

/** Call the returned function when the component stops showing this person. */
export function showsPresenceOf(userId: string): () => void {
  shownBy.set(userId, (shownBy.get(userId) ?? 0) + 1);
  return () => {
    const others = (shownBy.get(userId) ?? 0) - 1;
    if (others > 0) shownBy.set(userId, others);
    else shownBy.delete(userId);
  };
}

export function peopleOnScreen(): string[] {
  return [...shownBy.keys()];
}
