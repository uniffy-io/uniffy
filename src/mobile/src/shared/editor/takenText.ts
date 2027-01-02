import { afterDrawn } from "@shared/editor/afterDrawn";

/**
 * Tells whether the input drew the text it was given. React Native forgets a text when a key is
 * pressed before that, and gives it to the input again together with a later key. The keys in
 * between would be gone.
 */
export function createTakenText() {
  let drawnAt = Infinity;
  let callOff = () => {};
  const forget = () => {
    callOff();
    drawnAt = Infinity;
  };
  return {
    forget,
    given: () => {
      forget();
      callOff = afterDrawn(() => {
        drawnAt = performance.now();
      });
    },
    /** Whether a key came behind the text. After one that did not, the input needs a new text. */
    isTakenBy: (pressedAt: number): boolean => {
      if (pressedAt > drawnAt) return true;
      forget();
      return false;
    },
  };
}
