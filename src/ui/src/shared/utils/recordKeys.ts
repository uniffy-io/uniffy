/** Records keyed by a URL or server id check this before writing; these keys reach Object.prototype. */
export function isSafeRecordKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
