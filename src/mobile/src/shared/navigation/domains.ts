import { CalendarBlank, ChatCircle, FolderSimple, Kanban, NotePencil } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import type { TabName } from "@shared/navigation/tabRoutes";
import type { DomainKey } from "@theme/theme";

export type HubDomain = {
  key: Exclude<DomainKey, "agents">;
  tab: TabName;
  label: string;
  Icon: PhosphorIcon;
};

/** Stops of the wheel, left to right. Only from the middle one all of them are in sight. */
export const HUB_DOMAINS: readonly HubDomain[] = [
  { key: "notes", tab: "(notes)", label: "Notes", Icon: NotePencil },
  { key: "calendar", tab: "(calendar)", label: "Calendar", Icon: CalendarBlank },
  { key: "chat", tab: "(chat)", label: "Chat", Icon: ChatCircle },
  { key: "files", tab: "(files)", label: "Files", Icon: FolderSimple },
  { key: "projects", tab: "(projects)", label: "Projects", Icon: Kanban },
];

export const HUB_CENTER = Math.floor(HUB_DOMAINS.length / 2);
