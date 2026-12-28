/**
 * Resolves in a task of its own, so input and paint get their turn in the middle of long work. A
 * timer would do the same but runs once a second or less in a hidden tab.
 */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
