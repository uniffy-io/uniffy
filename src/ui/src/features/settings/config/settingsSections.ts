import type { ElementType } from "react";
import {
  PaintBrush,
  Key,
  Bell,
  UserCircle,
  ShieldCheck,
  Robot,
  Buildings,
  Phone,
} from "@phosphor-icons/react";

export type SettingsSection =
  | "appearance"
  | "shortcuts"
  | "notifications"
  | "profile"
  | "security"
  | "agents"
  | "calls"
  | "organization";

export const SETTINGS_SECTIONS: { id: SettingsSection; label: string; icon: ElementType }[] = [
  { id: "appearance", label: "Appearance", icon: PaintBrush },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Key },
  { id: "calls", label: "Calls", icon: Phone },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "profile", label: "Account", icon: UserCircle },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "agents", label: "Agents", icon: Robot },
  { id: "organization", label: "Organization", icon: Buildings },
];
