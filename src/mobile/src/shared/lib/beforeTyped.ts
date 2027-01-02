/** Text that comes back to its field goes before what was typed since. */
export function beforeTyped(text: string, typed: string): string {
  return typed.trim() ? `${text}\n${typed}` : text;
}
