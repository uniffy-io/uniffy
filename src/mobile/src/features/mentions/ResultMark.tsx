import React from "react";
import { Megaphone } from "phosphor-react-native";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { resultIcon } from "@features/search/searchResult";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { Avatar } from "@shared/components/Avatar";
import { IconTile } from "@shared/components/IconTile";
import { isBroadcastUrn } from "@shared/mentions/broadcastMentions";

/** The face of a person, a team or an agent, and the icon of anything else. */
export function ResultMark({ item, size }: { item: SerializedSearchResult; size: number }) {
  if (isBroadcastUrn(item.urn)) return <IconTile icon={Megaphone} size={size} />;
  switch (item.type) {
    case SearchResultType.USER:
      return <Avatar name={item.title} size={size} />;
    case SearchResultType.AGENT:
      return <Avatar name={item.title} size={size} isAgent />;
    case SearchResultType.TEAM:
      return <Avatar name={item.title} size={size} shape="team" />;
    default:
      return <IconTile icon={resultIcon(item)} size={size} />;
  }
}
