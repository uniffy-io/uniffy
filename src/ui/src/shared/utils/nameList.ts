const CONJUNCTION = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/** The names as one phrase, such as "Acme, Globex, and Initech"; a repeated name shows once. */
export function joinNames(names: Iterable<string>): string {
  return CONJUNCTION.format([...new Set(names)]);
}
