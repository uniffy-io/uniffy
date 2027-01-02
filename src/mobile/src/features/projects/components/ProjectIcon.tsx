import React from "react";
import {
  Bug,
  Cube,
  Globe,
  GraduationCap,
  Heart,
  Kanban,
  Lightning,
  Megaphone,
  Palette,
  Rocket,
  ShoppingCart,
  Star,
  Target,
  Trophy,
  Wrench,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { IconTile } from "@shared/components/IconTile";

/** Same set and same order as the web app's `utils/projectIcons.tsx`. */
export const PROJECT_ICONS: { name: string; label: string; Icon: PhosphorIcon }[] = [
  { name: "kanban", label: "Board", Icon: Kanban },
  { name: "megaphone", label: "Megaphone", Icon: Megaphone },
  { name: "wrench", label: "Wrench", Icon: Wrench },
  { name: "rocket", label: "Rocket", Icon: Rocket },
  { name: "lightning", label: "Lightning", Icon: Lightning },
  { name: "globe", label: "Globe", Icon: Globe },
  { name: "cart", label: "Cart", Icon: ShoppingCart },
  { name: "graduation", label: "Graduation cap", Icon: GraduationCap },
  { name: "palette", label: "Palette", Icon: Palette },
  { name: "bug", label: "Bug", Icon: Bug },
  { name: "target", label: "Target", Icon: Target },
  { name: "trophy", label: "Trophy", Icon: Trophy },
  { name: "cube", label: "Cube", Icon: Cube },
  { name: "heart", label: "Heart", Icon: Heart },
  { name: "star", label: "Star", Icon: Star },
];

const ICON_BY_NAME = new Map(PROJECT_ICONS.map(({ name, Icon }) => [name, Icon]));

/** The icon of a project on a tile in its shade. */
export function ProjectTile({ icon, color }: { icon: string; color: string | undefined }) {
  return <IconTile icon={ICON_BY_NAME.get(icon) ?? Kanban} color={color} />;
}
