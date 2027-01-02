// Reads the claims of a JWT without verifying them, which is the work of the server. Manual
// base64url decode because atob is not guaranteed across every Hermes/react-native-web combination.
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    if (char === "=") break;
    const value = B64_ALPHABET.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

type Claims = { exp?: unknown; sub?: unknown; org_id?: unknown };

function readPayload(token: string): Claims {
  const parts = token.split(".");
  if (parts.length !== 3) return {};
  try {
    return JSON.parse(base64UrlDecode(parts[1])) as Claims;
  } catch {
    return {};
  }
}

export function getTokenExpiryMs(token: string): number | null {
  const { exp } = readPayload(token);
  return typeof exp === "number" ? exp * 1000 : null;
}

/** The user a token belongs to. */
export function getTokenUserId(token: string): string | null {
  const { sub } = readPayload(token);
  return typeof sub === "string" && sub ? sub : null;
}

/** The organization a token was issued for. */
export function getTokenOrganizationId(token: string): string | null {
  const { org_id: organizationId } = readPayload(token);
  return typeof organizationId === "string" && organizationId ? organizationId : null;
}

const EXPIRY_BUFFER_MS = 60_000;

// A buffer so a request never leaves with a token that dies in flight.
export function isTokenExpiring(token: string): boolean {
  const expiry = getTokenExpiryMs(token);
  if (expiry === null) return false;
  return expiry - EXPIRY_BUFFER_MS <= Date.now();
}
