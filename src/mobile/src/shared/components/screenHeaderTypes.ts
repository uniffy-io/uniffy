import type React from "react";
import type { SFSymbol } from "expo-symbols";
import type { Icon as PhosphorIcon } from "phosphor-react-native";

/** One icon for both platforms: an SF Symbol in the native iOS header, Phosphor elsewhere. */
export type HeaderIcon = {
  sf: SFSymbol;
  /** Drawn while the action is active. */
  sfActive?: SFSymbol;
  /** Stands for a count before iOS 26, where bar buttons have no badge. */
  sfBadge?: SFSymbol;
  Icon: PhosphorIcon;
};

export type HeaderMenuItem = {
  key: string;
  label: string;
  subtitle?: string;
  icon?: HeaderIcon;
  onPress: () => void;
  /** Shows a check mark. */
  selected?: boolean;
  destructive?: boolean;
  disabled?: boolean;
};

export type HeaderMenuSection = { title?: string; items: HeaderMenuItem[] };

export type HeaderAction = {
  key: string;
  /** Spoken, and never shown. */
  label: string;
  icon: HeaderIcon;
  onPress?: () => void;
  /** Opens a menu in place of `onPress`. */
  menu?: HeaderMenuSection[];
  badge?: number;
  /** `neutral` for a number that asks for nothing. */
  badgeTone?: "alert" | "neutral";
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "success" | "danger";
};

export type HeaderSearch = {
  /** `button` opens a field on demand, `field` is always there. */
  mode: "button" | "field";
  placeholder: string;
  value: string;
  onChangeText: (text: string) => void;
  autoFocus?: boolean;
};

type HeaderPrimary = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
};

export type ScreenHeaderProps = {
  /** Also names the screen in the back menu, so it is set even where nothing shows it. */
  title: string;
  subtitle?: string;
  /** `root` is the first screen of a tab. `identity` shows who or what a conversation is with. */
  variant?: "root" | "detail" | "identity";
  /** A root without the large title of iOS, for a canvas that has no list to fold it away. */
  compact?: boolean;
  identity?: { avatar: React.ReactNode; onPress?: () => void; accessibilityLabel: string };
  leading?: { element: React.ReactNode; onPress: () => void; label: string };
  /** Two at most, search included. The rest goes to the menu. */
  actions?: HeaderAction[];
  menu?: HeaderMenuSection[];
  /** The button of a form. It stands alone, or with a menu. */
  primary?: HeaderPrimary;
  search?: HeaderSearch;
  /** The title appears once the `PageTitle` of the page scrolled out of sight. */
  titleOnScroll?: boolean;
  onBack?: () => void;
};
