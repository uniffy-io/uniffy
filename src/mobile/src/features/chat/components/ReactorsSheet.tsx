import React, { useMemo } from "react";
import { StyleSheet } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListRow } from "@shared/components/ListRow";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { GUTTER, SPACE } from "@theme/tokens";
import type { SerializedReaction } from "@features/chat/chatSerializer";
import type { ThreadPerson } from "@features/chat/components/MessageRow";

export function ReactorsSheet({
  reaction,
  currentUserId,
  resolveUserName,
  resolvePerson,
  onClose,
}: {
  reaction: SerializedReaction | null;
  currentUserId?: string;
  resolveUserName?: (userId: string) => string | undefined;
  resolvePerson?: (userId: string) => ThreadPerson | undefined;
  onClose: () => void;
}) {
  // The server bounds the reactor list, so `count` carries everyone the names do not.
  const { people, remaining } = useMemo(() => {
    if (!reaction) return { people: [], remaining: 0 };
    const others = reaction.userIds
      .filter((id) => id !== currentUserId)
      .map((id) => ({ id, name: resolveUserName?.(id) ?? id.slice(-6) }));
    const own = reaction.currentUserReacted ? [{ id: currentUserId ?? "", name: "You" }] : [];
    const all = [...own, ...others];
    return { people: all, remaining: Math.max(0, reaction.count - all.length) };
  }, [reaction, currentUserId, resolveUserName]);

  return (
    <BottomSheet visible={!!reaction} onClose={onClose}>
      <SheetHeader
        title={reaction ? `${reaction.emoji}  ${reaction.count}` : ""}
        subtitle={
          reaction?.count === 1 ? "1 person reacted" : `${reaction?.count ?? 0} people reacted`
        }
      />
      <SheetScroll>
        {people.map(({ id, name }) => {
          const person = resolvePerson?.(id);
          return (
            <ListRow
              key={id}
              leading={
                <Avatar name={person?.name ?? name} avatarUrl={person?.avatarUrl} size={40} />
              }
              title={name}
              separator={false}
            />
          );
        })}
        {remaining > 0 ? (
          <AppText variant="subhead" tone="secondary" style={styles.more}>
            and {remaining} more
          </AppText>
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  more: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
});
