import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { useFills } from "@shared/components/surfaceLevel";
import { useDirectory } from "@shared/directory/useDirectory";

const RING = 1.5;

/**
 * Overlapping avatars for a set of subject ids, with a "+n" chip past `max`.
 * Ids the directory cannot resolve still render - a removed member keeps a
 * neutral initial rather than silently shrinking the stack.
 */
export function SubjectAvatarStack({
  subjectIds,
  size = 24,
  max = 3,
}: {
  subjectIds: string[];
  size?: number;
  max?: number;
}) {
  const fills = useFills();
  const shown = subjectIds.slice(0, max);
  const { byId } = useDirectory(shown);

  if (subjectIds.length === 0) return null;

  const overflow = subjectIds.length - shown.length;
  const overlap = -Math.round(size * 0.3);
  // The ring has the color of what the stack lies on, so the faces look cut out.
  const ring = { borderWidth: RING, borderColor: fills.background };
  const names = shown.map((id) => byId.get(id)?.name ?? "Unknown").join(", ");

  return (
    <View
      style={styles.stack}
      accessible
      accessibilityLabel={overflow > 0 ? `${names} and ${overflow} more` : names}
    >
      {shown.map((id, index) => {
        const subject = byId.get(id);
        const isGroup = subject?.kind === "GROUP";
        return (
          <View
            key={id}
            style={[
              ring,
              { borderRadius: isGroup ? size * 0.28 + RING : size / 2 + RING },
              index > 0 && { marginLeft: overlap },
            ]}
          >
            <Avatar
              name={subject?.name ?? "?"}
              avatarUrl={subject?.avatarUrl}
              size={size}
              shape={isGroup ? "team" : "person"}
            />
          </View>
        );
      })}
      {overflow > 0 && (
        <View
          style={[
            styles.more,
            ring,
            {
              marginLeft: overlap,
              minWidth: size + RING * 2,
              height: size + RING * 2,
              borderRadius: size / 2 + RING,
              backgroundColor: fills.control,
            },
          ]}
        >
          <AppText variant="micro" tone="secondary" allowFontScaling={false}>
            +{overflow}
          </AppText>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { flexDirection: "row", alignItems: "center" },
  more: { alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
});
