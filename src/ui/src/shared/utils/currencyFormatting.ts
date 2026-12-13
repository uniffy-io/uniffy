/** Money flows over the wire as Decimal-as-string + ISO 4217 code; locale-aware formatting happens here so call sites stay clean. */
export function formatCurrency(
  amount: number | string,
  currency: string,
  locale: string = typeof navigator !== "undefined" ? navigator.language : "en-US",
): string {
  const value = typeof amount === "string" ? parseFloat(amount) : amount;
  if (!Number.isFinite(value)) return formatCurrency(0, currency, locale);
  const abs = Math.abs(value);
  const fractionDigits = abs > 0 && abs < 0.01 ? 4 : abs < 1 ? 3 : 2;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency || "EUR",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

interface MinorUnitsOptions {
  /** Drops the minor digits of a whole amount: "€7" rather than "€7.00". */
  trimWhole?: boolean;
  /** Defaults to the browser locale. */
  locale?: string;
}

function minorUnitsFormatter(currency: string, locale: string | undefined, digits?: number) {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    ...(digits === undefined
      ? {}
      : { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  });
}

/** Minor digits of a currency per ISO 4217 as the browser knows it: 2 for EUR, 0 for JPY. */
export function currencyDigits(currency: string): number {
  try {
    return minorUnitsFormatter(currency, "en-US").resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * Payment providers such as Stripe send integer minor units (cents) and a lower case code, unlike
 * the decimal strings `formatCurrency` takes.
 */
export function formatMinorUnits(
  minorUnits: number,
  currency: string,
  options: MinorUnitsOptions = {},
): string {
  const digits = currencyDigits(currency);
  const amount = minorUnits / 10 ** digits;
  const whole = minorUnits % 10 ** digits === 0;
  try {
    const formatter = minorUnitsFormatter(
      currency,
      options.locale,
      options.trimWhole && whole ? 0 : undefined,
    );
    return formatter.format(amount);
  } catch {
    // An empty or unknown code still shows the number rather than breaking the page.
    return new Intl.NumberFormat(options.locale, {
      minimumFractionDigits: whole && options.trimWhole ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(amount);
  }
}

/**
 * Minor units from a typed amount such as "7", "7.5" or "7,50"; null for anything else,
 * including more decimals than the currency has.
 */
export function parseMinorUnits(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const normalized = text.trim().replace(",", ".");
  const pattern = digits > 0 ? new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`) : /^\d+$/;
  if (!pattern.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, "0") || "0");
  return Number.isSafeInteger(minor) ? minor : null;
}

/** The plain number a price input starts from: "7.00" for 700 EUR cents, "500" for 500 JPY. */
export function minorUnitsInput(minorUnits: number, currency: string): string {
  const digits = currencyDigits(currency);
  return (minorUnits / 10 ** digits).toFixed(digits);
}

export function currencySymbol(
  currency: string,
  locale: string = typeof navigator !== "undefined" ? navigator.language : "en-US",
): string {
  const parts = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency || "EUR",
    currencyDisplay: "narrowSymbol",
  }).formatToParts(0);
  return parts.find((p) => p.type === "currency")?.value ?? currency;
}

/** Picker shortlist; orgs that need a code outside this list can type one in. */
export const COMMON_CURRENCIES: readonly string[] = [
  "EUR",
  "USD",
  "GBP",
  "BGN",
  "CHF",
  "JPY",
  "CAD",
  "AUD",
  "PLN",
  "CZK",
  "RON",
  "SEK",
  "NOK",
  "DKK",
  "HUF",
];
