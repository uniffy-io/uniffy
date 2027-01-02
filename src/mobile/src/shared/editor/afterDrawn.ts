/**
 * Runs something once the phone has drawn the last render. The first frame can begin before the
 * phone has that render, and the second one finds it drawn. Gives back what calls it off.
 */
export function afterDrawn(run: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(run);
  });
  return () => cancelAnimationFrame(frame);
}
