import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { StatusPill } from "@shared/components/StatusPill";
import type { PillTone } from "@shared/components/StatusPill";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { SubjectAvatarStack } from "@shared/directory/SubjectAvatarStack";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import { NODE_H, NODE_W } from "@features/projects/graphLayout";
import type { LayoutNode, NodeState } from "@features/projects/graphLayout";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";
import { formatTaskDate } from "@features/projects/taskDates";
import { isTaskOverdue } from "@features/projects/taskFilters";

/** The smallest avatar whose initials reach the smallest text of the app. */
const AVATAR = 28;

/** What a task means for the others, in the order the legend explains it. */
export const NODE_STATES: { state: NodeState; label: string; tone: PillTone; meaning: string }[] = [
  { state: "blocker", label: "Blocker", tone: "danger", meaning: "Others wait for it" },
  { state: "blocked", label: "Blocked", tone: "warning", meaning: "Waits for an open task" },
  { state: "free", label: "Free", tone: "success", meaning: "What blocked it is done" },
];

const STATE_BY_NAME = new Map(NODE_STATES.map((entry) => [entry.state, entry]));

type GraphTaskNodeProps = {
  node: LayoutNode;
  projectSlug: string;
  status: PlainSelectOption | undefined;
  priority: PlainSelectOption | undefined;
  onCriticalPath: boolean;
  downstreamCount: number;
  onPress: (taskId: string) => void;
};

export const GraphTaskNode = React.memo(function GraphTaskNode({
  node,
  projectSlug,
  status,
  priority,
  onCriticalPath,
  downstreamCount,
  onPress,
}: GraphTaskNodeProps) {
  const T = useTheme();
  const overdue = !!node.dueDate && !node.completed && isTaskOverdue(node.dueDate);
  const state = STATE_BY_NAME.get(node.state);
  const edge = { blocker: T.red, blocked: T.yellow, free: T.green, completed: null, neutral: null }[
    node.state
  ];
  const key = `${projectSlug}-${node.number}`;

  return (
    <Touch
      style={[
        styles.node,
        {
          left: node.x,
          top: node.y,
          backgroundColor: T.card,
          borderColor: onCriticalPath ? T.accentText : (edge ?? T.border),
          borderWidth: onCriticalPath ? 2.5 : 1,
        },
      ]}
      onPress={() => onPress(node.id)}
      accessibilityLabel={[
        node.title,
        status?.label,
        key,
        state?.label,
        node.dueDate
          ? `${overdue ? "overdue since" : "due"} ${formatTaskDate(node.dueDate)}`
          : null,
        onCriticalPath ? `on the critical path, ${downstreamCount} depend on it` : null,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <SurfaceLevelContext.Provider value="card">
        <View style={styles.top}>
          <StatusGlyph status={status} size={18} />
          <AppText
            variant="caption"
            tone="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={styles.key}
          >
            {key}
          </AppText>
          {priority ? <PriorityGlyph priority={priority} size={14} /> : null}
          <View style={styles.end}>
            {onCriticalPath && downstreamCount > 0 ? (
              <StatusPill label={`${downstreamCount} wait`} tone="accent" />
            ) : state ? (
              <StatusPill label={state.label} tone={state.tone} />
            ) : null}
          </View>
        </View>

        <AppText
          variant="subhead"
          weight="semibold"
          tone={node.completed ? "secondary" : "primary"}
          numberOfLines={2}
          maxFontSizeMultiplier={1}
          style={styles.title}
        >
          {node.title}
        </AppText>

        <View style={styles.bottom}>
          <AppText
            variant="caption"
            tone={overdue ? "danger" : "secondary"}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={styles.due}
          >
            {node.dueDate ? formatTaskDate(node.dueDate) : ""}
          </AppText>
          <SubjectAvatarStack subjectIds={node.assigneeIds} size={AVATAR} max={2} />
        </View>
      </SurfaceLevelContext.Provider>
    </Touch>
  );
});

const styles = StyleSheet.create({
  node: {
    position: "absolute",
    width: NODE_W,
    height: NODE_H,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: SPACE.md,
    paddingVertical: 10,
  },
  top: { flexDirection: "row", alignItems: "center", gap: 6, height: 24 },
  // Shrinks first: the state beside it carries more than the task number does.
  key: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  end: { marginLeft: "auto" },
  title: { flex: 1, marginTop: SPACE.xs },
  bottom: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: AVATAR },
  due: { flex: 1 },
});
