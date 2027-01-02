import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Buildings, Lock } from "phosphor-react-native";
import { router, useLocalSearchParams } from "expo-router";
import { NotOpened } from "@shared/components/ErrorState";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { Touch } from "@shared/components/Touch";
import { EditorField, EditorFieldTools } from "@shared/editor/EditorField";
import { useEditorField } from "@shared/editor/useEditorField";
import { useTheme } from "@shared/hooks/useTheme";
import { columnWidth } from "@shared/lib/columnWidth";
import { useAuth } from "@core/providers/AuthContext";
import { SPACE } from "@theme/tokens";
import { FormTitleInput } from "@shared/components/FormTitleInput";
import { readState } from "@shared/lib/failedRead";
import { PROJECT_ICONS } from "@features/projects/components/ProjectIcon";
import { useCreateProject, useUpdateProject } from "@features/projects/useProjectMutations";
import { useProject } from "@features/projects/useProjects";

const ICON_CELL = 48;

const VISIBILITY = [
  { value: "PRIVATE", label: "Private", text: "Only you and the people you add", Icon: Lock },
  {
    value: "ORGANIZATION",
    label: "Organization",
    text: "Everyone in your organization",
    Icon: Buildings,
  },
] as const;

export function CreateProjectScreen() {
  const T = useTheme();
  const { organizationId } = useAuth();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  const isEditing = !!projectId;
  const projectQuery = useProject(projectId);
  const createProject = useCreateProject();
  const updateProject = useUpdateProject();

  const [name, setName] = useState("");
  const description = useEditorField(organizationId);
  const { open: openDescription } = description.editor;
  const [selectedIcon, setSelectedIcon] = useState("kanban");
  const [visibility, setVisibility] = useState<"PRIVATE" | "ORGANIZATION">("PRIVATE");

  // Prefill editable fields once the project to edit loads. Adjusting state
  // during render (guarded to run once) avoids an effect that would cascade a
  // second render.
  const project = projectQuery.data;
  const [prefilled, setPrefilled] = useState(false);
  if (project && !prefilled) {
    setPrefilled(true);
    setName(project.name);
    if (project.icon) setSelectedIcon(project.icon);
    setVisibility(project.visibility);
  }

  // What the form began with, so a save without a change keeps what others wrote meanwhile.
  const openedDescription = useRef<string | null>(null);
  useEffect(() => {
    if (!project || openedDescription.current !== null) return;
    openedDescription.current = project.description;
    openDescription(project.description);
  }, [project, openDescription]);

  const isSaving = createProject.isPending || updateProject.isPending;
  const canSave = name.trim().length > 0 && !isSaving;

  function handleSave() {
    if (!canSave) return;
    const text = description.editor.getSource();
    if (isEditing && projectId) {
      updateProject.mutate(
        {
          projectId,
          name: name.trim(),
          description: text === openedDescription.current ? undefined : text.trim(),
          icon: selectedIcon,
          visibility,
        },
        { onSuccess: () => router.back() },
      );
    } else {
      createProject.mutate(
        {
          name: name.trim(),
          description: text.trim() || undefined,
          icon: selectedIcon,
          visibility,
        },
        { onSuccess: () => router.back() },
      );
    }
  }

  return (
    <Screen
      background="grouped"
      header={
        <ScreenHeader
          title={isEditing ? "Edit project" : "New project"}
          primary={{
            label: isEditing ? "Save" : "Create",
            onPress: handleSave,
            disabled: !canSave,
            busy: isSaving,
          }}
        />
      }
    >
      <ScreenScroll
        keyboard
        toolsHeight={description.toolsHeight}
        state={isEditing ? readState(projectQuery) : "ready"}
        error={
          <NotOpened
            what="project"
            error={projectQuery.error}
            retrying={projectQuery.isFetching}
            onRetry={() => void projectQuery.refetch()}
          />
        }
      >
        <FormTitleInput
          value={name}
          onChangeText={setName}
          placeholder="Project name"
          autoFocus={!isEditing}
          next={description.editor.input.ref}
        />

        <ListGroup title="Description">
          <EditorField text={description} placeholder="What this project is about" />
        </ListGroup>

        <ListGroup title="Icon">
          <View style={styles.icons} accessibilityRole="radiogroup">
            {PROJECT_ICONS.map(({ name: iconName, label, Icon }) => {
              const selected = selectedIcon === iconName;
              return (
                <View key={iconName} style={styles.iconSlot}>
                  <Touch
                    style={[styles.icon, selected && { backgroundColor: T.accentSoft }]}
                    onPress={() => setSelectedIcon(iconName)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={label}
                  >
                    <Icon
                      key={selected ? "on" : "off"}
                      size={26}
                      color={selected ? T.accentText : T.textDim}
                      weight={selected ? "fill" : "regular"}
                    />
                  </Touch>
                </View>
              );
            })}
          </View>
        </ListGroup>

        <ListGroup title="Who can see it">
          {VISIBILITY.map(({ value, label, text, Icon }) => (
            <ListRow
              key={value}
              icon={Icon}
              title={label}
              subtitle={text}
              selected={visibility === value}
              onPress={() => setVisibility(value)}
              accessibilityRole="radio"
              checked={visibility === value}
            />
          ))}
        </ListGroup>
      </ScreenScroll>
      <EditorFieldTools text={description} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  icons: { flexDirection: "row", flexWrap: "wrap", padding: SPACE.sm, rowGap: SPACE.xs },
  iconSlot: { width: columnWidth(5), alignItems: "center" },
  icon: {
    width: ICON_CELL,
    height: ICON_CELL,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
