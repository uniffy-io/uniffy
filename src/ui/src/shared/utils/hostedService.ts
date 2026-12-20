export const HOSTED_SERVICE_HOSTNAME = "cloud.uniffy.io";
export const TERMS_URL = "https://uniffy.io/terms/";
export const PRIVACY_URL = "https://uniffy.io/privacy/";

/**
 * True for the service Uniffy runs. Its terms and privacy policy do not speak for a server
 * someone else operates, so the app shows them there only.
 */
export function isHostedService(hostname: string = window.location.hostname): boolean {
  return hostname.toLowerCase() === HOSTED_SERVICE_HOSTNAME;
}
