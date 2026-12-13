import { describe, expect, it } from "vitest";
import {
  currencyDigits,
  formatMinorUnits,
  minorUnitsInput,
  parseMinorUnits,
} from "@/shared/utils/currencyFormatting";

describe("parseMinorUnits", () => {
  it("reads whole and decimal amounts into minor units", () => {
    expect(parseMinorUnits("7", "eur")).toBe(700);
    expect(parseMinorUnits(" 7.5 ", "eur")).toBe(750);
    expect(parseMinorUnits("7.05", "eur")).toBe(705);
    expect(parseMinorUnits("0", "eur")).toBe(0);
  });

  it("takes a decimal comma", () => {
    expect(parseMinorUnits("12,50", "eur")).toBe(1_250);
  });

  it("refuses more decimals than the currency has", () => {
    expect(parseMinorUnits("7.005", "eur")).toBeNull();
    expect(parseMinorUnits("500.5", "jpy")).toBeNull();
    expect(parseMinorUnits("500", "jpy")).toBe(500);
  });

  it("refuses anything that is not a plain amount", () => {
    for (const text of ["", "-7", "7.", ".5", "1e3", "€7", "7 50"]) {
      expect(parseMinorUnits(text, "eur"), text).toBeNull();
    }
  });

  it("writes minor units back as the plain number an input starts from", () => {
    expect(minorUnitsInput(700, "eur")).toBe("7.00");
    expect(minorUnitsInput(1_255, "eur")).toBe("12.55");
    expect(minorUnitsInput(500, "jpy")).toBe("500");
    expect(parseMinorUnits(minorUnitsInput(1_255, "eur"), "eur")).toBe(1_255);
  });
});

describe("formatMinorUnits", () => {
  it("reads minor units in the currency Stripe sends in lower case", () => {
    expect(formatMinorUnits(700, "eur", { locale: "en-US" })).toBe("€7.00");
    expect(formatMinorUnits(4_900, "usd", { locale: "en-US" })).toBe("$49.00");
  });

  it("keeps cents", () => {
    expect(formatMinorUnits(1_234_567, "eur", { locale: "en-US" })).toBe("€12,345.67");
  });

  it("trims the minor digits of a whole amount on request", () => {
    expect(formatMinorUnits(1_500, "eur", { locale: "en-US", trimWhole: true })).toBe("€15");
    expect(formatMinorUnits(1_550, "eur", { locale: "en-US", trimWhole: true })).toBe("€15.50");
  });

  it("follows the locale", () => {
    expect(formatMinorUnits(700, "eur", { locale: "de-DE" })).toBe("7,00 €");
  });

  it("treats a zero decimal currency as whole units", () => {
    expect(currencyDigits("jpy")).toBe(0);
    expect(formatMinorUnits(500, "jpy", { locale: "en-US" })).toBe("¥500");
  });

  it("formats zero", () => {
    expect(formatMinorUnits(0, "eur", { locale: "en-US", trimWhole: true })).toBe("€0");
  });

  it("still shows the number without a usable currency", () => {
    expect(formatMinorUnits(700, "", { locale: "en-US" })).toBe("7.00");
  });
});
