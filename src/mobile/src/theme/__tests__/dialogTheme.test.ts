import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DARK, LIGHT, type ThemeColors } from "@theme/theme";

const RESOURCES = new URL("../../../plugins/dialog-theme/res/", import.meta.url);

function colors(folder: "values" | "values-night"): Record<string, string> {
  const xml = readFileSync(new URL(`${folder}/uniffy_dialog_colors.xml`, RESOURCES), "utf8");
  const entries = xml.matchAll(/<color name="uniffy_dialog_(\w+)">(#[0-9a-f]{6})<\/color>/g);
  return Object.fromEntries([...entries].map(([, name, hex]) => [name, hex]));
}

const expected = (theme: ThemeColors) => ({
  surface: theme.surfaceHover,
  title: theme.text,
  text: theme.textDim,
  button: theme.accentText,
});

describe("colors of the system dialogs on Android", () => {
  it("are those of the light theme", () => {
    expect(colors("values")).toEqual(expected(LIGHT));
  });

  it("are those of the dark theme", () => {
    expect(colors("values-night")).toEqual(expected(DARK));
  });
});
