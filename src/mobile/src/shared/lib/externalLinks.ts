import { Alert, Linking } from "react-native";

export const TERMS_URL = "https://uniffy.io/terms/";
export const PRIVACY_URL = "https://uniffy.io/privacy/";
export const DOCS_URL = "https://uniffy.io/docs/";
export const WEBSITE_URL = "https://uniffy.io/";
export const SUPPORT_EMAIL = "support@uniffy.io";

export function openExternalLink(url: string): void {
  Linking.openURL(url).catch(() => {
    Alert.alert("Could not open the link", url);
  });
}

// A device with no mail account cannot open a mailto link, so the address is shown instead.
export function composeSupportEmail(subject: string): void {
  const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
  Linking.openURL(url).catch(() => {
    Alert.alert("Contact us", `Write to ${SUPPORT_EMAIL}`);
  });
}
