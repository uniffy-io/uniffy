import { describe, expect, it } from "vitest";
import { avatarGradient } from "@theme/avatarGradients";

describe("avatarGradient", () => {
  // The expected colors are those the web app gives to the same names.
  it.each([
    ["Bob Smith", "#694aff", "#fd7eea"],
    ["Alice Johnson", "#fd7eea", "#694aff"],
    ["Nina Petrova", "#b364f4", "#fd7eea"],
    ["Georgi Dimitrov", "#8e57fa", "#fd7eea"],
    ["Мария Иванова", "#694aff", "#fd7eea"],
    ["Uniffy", "#8e57fa", "#b364f4"],
    ["", "#694aff", "#fd7eea"],
  ])("gives %s the colors of the web app", (name, start, end) => {
    expect(avatarGradient(name, false)).toEqual([start, end]);
  });

  it("gives an agent darker colors than a person of the same name", () => {
    expect(avatarGradient("Bob Smith", true)).toEqual(["#4a34b3", "#b158a4"]);
  });
});
