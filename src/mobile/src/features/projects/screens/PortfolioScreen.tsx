import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Briefcase } from "phosphor-react-native";
import { router } from "expo-router";
import { AppText } from "@shared/components/AppText";
import { EmptyState } from "@shared/components/EmptyState";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import { StatusPill } from "@shared/components/StatusPill";
import type { PillTone } from "@shared/components/StatusPill";
import { GUTTER, SPACE } from "@theme/tokens";
import { ProgressBar } from "@shared/components/ProgressBar";
import { ProjectTile } from "@features/projects/components/ProjectIcon";
import {
  PROJECT_HEALTH_LABELS,
  projectHealth,
  projectStats,
  tasksDoneLabel,
} from "@features/projects/projectsSerializer";
import type { ProjectHealth, SerializedProject } from "@features/projects/projectsSerializer";
import { formatMinutes } from "@features/projects/timeFormatting";
import { useProjectShades, useProjectsList } from "@features/projects/useProjects";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { readState } from "@shared/lib/failedRead";

const NO_PROJECTS: SerializedProject[] = [];

// Worst first, so the projects that need attention are at the top.
const HEALTH_RANK: Record<ProjectHealth, number> = {
  behind: 0,
  at_risk: 1,
  on_track: 2,
  not_started: 3,
};

const HEALTH_TONE: Record<ProjectHealth, PillTone> = {
  behind: "danger",
  at_risk: "warning",
  on_track: "success",
  not_started: "neutral",
};

/** The server counts subtasks here and leaves them out of the finished share. */
function overdueLabel(count: number): string {
  return `${count} overdue ${count === 1 ? "task or subtask" : "tasks and subtasks"}`;
}

export function PortfolioScreen() {
  const projectsQuery = useProjectsList();
  const refresh = usePullRefresh(projectsQuery.refetch);
  const shades = useProjectShades();
  const projects = projectsQuery.data ?? NO_PROJECTS;

  const ordered = useMemo(
    () =>
      [...projects].sort(
        (a, b) =>
          HEALTH_RANK[projectHealth(a)] - HEALTH_RANK[projectHealth(b)] ||
          a.name.localeCompare(b.name),
      ),
    [projects],
  );

  return (
    <Screen header={<ScreenHeader title="Portfolio" />}>
      <ScreenList
        data={ordered}
        keyExtractor={(project) => project.id}
        state={readState(projectsQuery)}
        onRetry={() => void projectsQuery.refetch()}
        loading={<LoadingState leading="tile" />}
        refresh={refresh}
        ListHeaderComponent={
          projects.length > 0 ? (
            <>
              <Summary projects={projects} />
              <SectionHeader title="Projects" count={projects.length} style={styles.section} />
            </>
          ) : null
        }
        empty={
          <EmptyState
            icon={Briefcase}
            title="No projects yet"
            text="Create one to see how your projects are doing."
            action={{ label: "New project", onPress: () => router.push("/projects/create") }}
          />
        }
        renderItem={({ item }) => <PortfolioRow project={item} shade={shades[item.id]} />}
      />
    </Screen>
  );
}

function Summary({ projects }: { projects: SerializedProject[] }) {
  const totals = projects.reduce(
    (sum, project) => ({
      tasks: sum.tasks + project.taskCount,
      done: sum.done + project.completedTaskCount,
      overdue: sum.overdue + project.overdueTaskCount,
      estimated: sum.estimated + project.estimatedMinutes,
      spent: sum.spent + project.timeSpentMinutes,
    }),
    { tasks: 0, done: 0, overdue: 0, estimated: 0, spent: 0 },
  );
  const progress = totals.tasks === 0 ? 0 : Math.round((totals.done / totals.tasks) * 100);
  const over = totals.estimated > 0 && totals.spent > totals.estimated;

  return (
    <View style={styles.summary}>
      <View>
        <AppText variant="title2">{progress}% done</AppText>
        <AppText variant="subhead" tone="secondary">
          {tasksDoneLabel({ done: totals.done, total: totals.tasks })}
        </AppText>
      </View>
      <ProgressBar percent={progress} />
      <View style={styles.facts}>
        <Fact
          label="Overdue tasks and subtasks"
          value={`${totals.overdue}`}
          alert={totals.overdue > 0}
        />
        <Fact
          label="Estimated"
          value={totals.estimated > 0 ? formatMinutes(totals.estimated) : "None"}
        />
        <Fact
          label={over ? "Spent, over the estimate" : "Spent"}
          value={totals.spent > 0 ? formatMinutes(totals.spent) : "None"}
          alert={over}
        />
      </View>
    </View>
  );
}

function Fact({ label, value, alert = false }: { label: string; value: string; alert?: boolean }) {
  return (
    <View style={styles.fact}>
      <AppText variant="headline" tone={alert ? "danger" : "primary"}>
        {value}
      </AppText>
      <AppText variant="footnote" tone="secondary">
        {label}
      </AppText>
    </View>
  );
}

function PortfolioRow({
  project,
  shade,
}: {
  project: SerializedProject;
  shade: string | undefined;
}) {
  const stats = projectStats(project);
  const health = projectHealth(project);
  const over =
    project.estimatedMinutes > 0 ? project.timeSpentMinutes - project.estimatedMinutes : 0;
  const warnings = [
    project.overdueTaskCount > 0 ? overdueLabel(project.overdueTaskCount) : null,
    over > 0 ? `${formatMinutes(over)} over the estimate` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const summary = [
    tasksDoneLabel(stats),
    project.estimatedMinutes > 0
      ? `${formatMinutes(project.timeSpentMinutes)} of ${formatMinutes(project.estimatedMinutes)}`
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <ListRow
      leading={<ProjectTile icon={project.icon} color={shade} />}
      title={project.name}
      subtitle={summary}
      titleAccessory={
        <StatusPill
          label={PROJECT_HEALTH_LABELS[health]}
          tone={HEALTH_TONE[health]}
          style={styles.health}
        />
      }
      onPress={() => router.push(`/projects/${project.id}`)}
      accessibilityLabel={[project.name, PROJECT_HEALTH_LABELS[health], summary, warnings]
        .filter(Boolean)
        .join(", ")}
      // The bar closes the row already, and a line right below it reads as a second one.
      separator={false}
    >
      <ProgressBar percent={stats.progress} style={styles.progress} />
      {warnings ? (
        <AppText variant="footnote" tone="danger" style={styles.warning}>
          {warnings}
        </AppText>
      ) : null}
    </ListRow>
  );
}

const styles = StyleSheet.create({
  summary: { gap: SPACE.md, paddingHorizontal: GUTTER, paddingTop: SPACE.sm },
  facts: { flexDirection: "row", gap: SPACE.md, paddingTop: SPACE.xs },
  fact: { flex: 1 },
  section: { paddingTop: SPACE.xxl },
  health: { marginLeft: "auto" },
  progress: { marginTop: SPACE.sm },
  warning: { marginTop: SPACE.xs },
});
