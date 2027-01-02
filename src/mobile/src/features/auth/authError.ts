import { Code, ConnectError } from "@connectrpc/connect";
import { OFFLINE_MESSAGE, failedOffline } from "@core/api/offline";

const UNREACHABLE = "Could not reach the server. Check your connection.";
const SERVER_FAILED = "Something went wrong on the server. Try again.";
const FAILED = "Something went wrong. Try again.";

// A phone reports our own deadline as canceled.
const TIMED_OUT = [Code.DeadlineExceeded, Code.Canceled];
const UNREACHABLE_CODES = new Set([
  ...TIMED_OUT,
  Code.Unavailable,
  Code.Unimplemented,
  Code.Unknown,
]);
// What the server puts in front of a sentence it wrote for the reader.
const PREFIX = /^(?:Validation error on '[^']+'|Authentication failed): /;

export const NO_ADDRESS = "This is not a server address. Enter one like uniffy.example.com.";
const ONLY_HTTPS =
  "This app connects over https only. Use an https address, or set up https on the server.";
// Android and iOS refuse plain http before anything is sent. Their words are the only sign of it.
const PLAIN_HTTP_REFUSED = /cleartext|app transport security/i;
const NOT_TRUSTED = /\b(?:ssl|tls)|certificat|certpath|trust anchor/i;

/** Why no Uniffy server answered at this address, or undefined when one did. */
export function serverProblem(error: unknown, server: string): string | undefined {
  if (failedOffline(error)) return OFFLINE_MESSAGE;
  if (!(error instanceof ConnectError)) return undefined;
  const { cause, code, rawMessage } = error;
  const name = server.replace(/^https?:\/\//, "");
  if (cause !== undefined || TIMED_OUT.includes(code)) {
    // The text names the host, which can be called tls.example.com.
    const text = rawMessage.replaceAll(name.replace(/:\d+$/, ""), "");
    if (PLAIN_HTTP_REFUSED.test(text)) return ONLY_HTTPS;
    if (NOT_TRUSTED.test(text))
      return `No secure connection to ${name}. The server needs https with a valid certificate.`;
    return `Could not reach ${name}. Check the address and your connection.`;
  }
  if (/^HTTP 5(?!01)/.test(rawMessage)) return SERVER_FAILED;
  const stranger =
    !rawMessage ||
    code === Code.Unimplemented ||
    /^(?:HTTP \d|unsupported content type)/.test(rawMessage);
  return stranger ? `There is no Uniffy server at ${name}. Check the address.` : undefined;
}

/**
 * The refusal of a sign-in, a registration or a code, in words. The server writes those for the
 * reader. A failed request has text of the network library, which says nothing to anybody.
 * With `server`, the address a person just chose, it says what is wrong with that.
 */
export function authErrorMessage(error: unknown, server?: string): string {
  const problem = server && serverProblem(error, server);
  if (problem) return problem;
  if (failedOffline(error)) return OFFLINE_MESSAGE;
  if (!(error instanceof ConnectError)) return FAILED;
  const answered = error.cause === undefined && !/^HTTP \d/.test(error.rawMessage);
  if (!answered || UNREACHABLE_CODES.has(error.code)) return UNREACHABLE;
  if (error.code === Code.Internal) return SERVER_FAILED;
  const text = error.rawMessage.replace(PREFIX, "").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : FAILED;
}
