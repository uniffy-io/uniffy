export type SecondFactorMethod = "totp" | "recovery_code";

export const TOTP_CODE_LENGTH = 6;

/** An authenticator code is six digits, so anything else typed or pasted is dropped. */
export function normalizeSecondFactorCode(raw: string, method: SecondFactorMethod): string {
  return method === "totp" ? raw.replace(/\D+/g, "").slice(0, TOTP_CODE_LENGTH) : raw;
}
