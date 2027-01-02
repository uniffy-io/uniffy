/** A name without line breaks, which a paste or a keyboard can bring into a field that wraps. */
export function oneLine(text: string): string {
  return text
    .replace(/^[\r\n\u2028\u2029]+|[\r\n\u2028\u2029]+$/g, "")
    .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
}
