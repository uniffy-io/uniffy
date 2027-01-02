import { expect, it } from "vitest";
import { oneLine } from "@shared/lib/oneLine";

it.each([
  ["Plan for May", "Plan for May"],
  ["Plan\nfor May", "Plan for May"],
  ["Plan \r\n\r\n for May", "Plan for May"],
  ["Plan for May\n", "Plan for May"],
  ["\n\nPlan", "Plan"],
  ["Plan\u2028for\u2029May", "Plan for May"],
  ["Plan ", "Plan "],
  ["a  b", "a  b"],
])("keeps a name on one line, %j", (text, expected) => {
  expect(oneLine(text)).toBe(expected);
});
