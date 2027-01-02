import type { Tag as ProtoTag, TaggedContentItem } from "@uniffy/proto/tags/v1/tags_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import type { UrnMetadata } from "@uniffy/proto/search/v1/search_pb";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { Domain } from "@core/types";
import { urnTypeOf, type UrnType } from "@shared/lib/contentTypes";
import { isHexColor } from "@theme/colorUtils";
import { routeFromUrn } from "@features/notifications/notificationSerializer";

export interface SerializedTag {
  id: string;
  name: string;
  color: string;
  description: string;
  usageCount: number;
}

export interface SerializedTaggedItem {
  urn: string;
  title: string;
  snippet: string;
  type: UrnType | null;
  domain: Domain | null;
  route: string | null;
  /** Last content change, ISO. */
  updatedAt: string;
}

const CONTENT_TYPE_DOMAIN: Partial<Record<number, Domain>> = {
  [ContentType.NOTE]: "notes",
  [ContentType.FILE]: "files",
  [ContentType.FOLDER]: "files",
  [ContentType.CALENDAR_EVENT]: "calendar",
  [ContentType.PROJECT]: "projects",
  [ContentType.TASK]: "projects",
  [ContentType.CHAT]: "chat",
};

function contentTypeToDomain(type: ContentType): Domain | null {
  return CONTENT_TYPE_DOMAIN[type] ?? null;
}

/** The server files a tag under the Latin letters and digits of its name, so it needs one. */
export function isTagName(name: string): boolean {
  return /[a-z0-9]/i.test(name);
}

/** The colors offered for a tag. */
export const TAG_COLORS = [
  { value: "#3B82F6", name: "Blue" },
  { value: "#8B5CF6", name: "Violet" },
  { value: "#10B981", name: "Green" },
  { value: "#EF4444", name: "Red" },
  { value: "#F59E0B", name: "Amber" },
  { value: "#EC4899", name: "Pink" },
  { value: "#14B8A6", name: "Teal" },
  { value: "#6366F1", name: "Indigo" },
  { value: "#64748B", name: "Slate" },
];

const VIOLET = TAG_COLORS[1].value;

export function tagToPlain(proto: ProtoTag): SerializedTag {
  return {
    id: proto.id,
    name: proto.name,
    // Stored as the client sent it, so it can be anything.
    color: isHexColor(proto.color) ? proto.color : VIOLET,
    description: proto.description || "",
    usageCount: proto.usageCount,
  };
}

/**
 * The list carries bare URNs; the resolver supplies title, snippet, and last
 * change, the way the web's cards fill themselves. An unresolved item (gone
 * or out of reach since it was tagged) keeps its assignment date as the age.
 */
export function taggedItemToPlain(
  proto: TaggedContentItem,
  resolved?: UrnMetadata,
): SerializedTaggedItem {
  const changedAt = resolved?.metadata["updated_at"];
  const stamp = proto.updatedAt ?? proto.assignedAt;
  return {
    urn: proto.urn,
    title: resolved?.title || proto.title || "Untitled",
    snippet: resolved?.description || proto.snippet || "",
    type: urnTypeOf(proto.urn),
    domain: contentTypeToDomain(proto.contentType),
    route: routeFromUrn(proto.urn),
    updatedAt: changedAt || (stamp ? timestampDate(stamp).toISOString() : ""),
  };
}
