import {
  CalendarBlank,
  ChatCircle,
  ChatText,
  CheckSquare,
  Door,
  File,
  FileText,
  FolderSimple,
  Kanban,
  LinkSimple,
  Phone,
  Robot,
  Tag,
  Timer,
  User,
  UsersThree,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { urnTypeOf } from "@shared/lib/contentTypes";
import type { UrnType } from "@shared/lib/contentTypes";

/** One icon per kind of item, in every list, search, picker and mention. */
export const CONTENT_ICONS: Record<UrnType, PhosphorIcon> = {
  AGENT: Robot,
  AGENT_CHAT: Robot,
  AGENT_CRON_TASK: Timer,
  AGENT_FOLDER: FolderSimple,
  CALENDAR: CalendarBlank,
  CALENDAR_EVENT: CalendarBlank,
  CALL: Phone,
  CHAT: ChatCircle,
  CHAT_MESSAGE: ChatText,
  FILE: File,
  FOLDER: FolderSimple,
  NOTE: FileText,
  PROJECT: Kanban,
  ROOM: Door,
  TAG: Tag,
  TASK: CheckSquare,
  TEAM: UsersThree,
  USER: User,
};

export function iconForUrn(urn: string): PhosphorIcon {
  const type = urnTypeOf(urn);
  return type ? CONTENT_ICONS[type] : LinkSimple;
}
