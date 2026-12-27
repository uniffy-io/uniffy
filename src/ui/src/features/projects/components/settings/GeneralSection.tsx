import { useState, useEffect, useRef } from "react";
import { Check } from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { SettingGroup, SettingRow, SettingsFooter } from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TagPicker, type TagPickerHandle } from "@/features/tags";
import { updateProject } from "@/features/projects/store/projectsThunks";
import { ProjectIcon, type ProjectIconName } from "@/features/projects/utils/projectIcons";
import type { Project } from "@/features/projects/types";

const ICON_OPTIONS: ProjectIconName[] = [
  "kanban",
  "rocket",
  "megaphone",
  "wrench",
  "globe",
  "target",
  "palette",
  "cart",
  "graduation",
  "trophy",
  "cube",
  "heart",
];

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

interface GeneralSectionProps {
  project: Project;
}

export function GeneralSection({ project }: GeneralSectionProps) {
  const dispatch = useAppDispatch();
  const tagPickerRef = useRef<TagPickerHandle>(null);
  const sourceRef = useRef(project);

  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description || "");
  const [slug, setSlug] = useState(project.slug || "");
  const [icon, setIcon] = useState<ProjectIconName>((project.icon || "kanban") as ProjectIconName);
  const [tagIds, setTagIds] = useState<string[]>(project.tagIds ?? []);
  const [hasPendingTag, setHasPendingTag] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const previous = sourceRef.current;
    sourceRef.current = project;
    if (
      previous.id === project.id &&
      previous.name === project.name &&
      previous.description === project.description &&
      previous.slug === project.slug &&
      previous.icon === project.icon &&
      sameIds(previous.tagIds ?? [], project.tagIds ?? [])
    )
      return;

    // Only changed server values replace a draft; equivalent refreshes keep local edits.
    // eslint-disable-next-line react/react-compiler
    setName(project.name);
    setDescription(project.description || "");
    setSlug(project.slug || "");
    setIcon((project.icon || "kanban") as ProjectIconName);
    setTagIds(project.tagIds ?? []);
  }, [project]);

  const tagsChanged = !sameIds(tagIds, project.tagIds ?? []);

  const isDirty =
    name !== project.name ||
    description !== (project.description || "") ||
    slug !== (project.slug || "") ||
    icon !== (project.icon || "kanban") ||
    tagsChanged;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || (!isDirty && !hasPendingTag) || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const committedTagIds = (await tagPickerRef.current?.commit()) ?? null;
      if (committedTagIds === null) return;
      await dispatch(
        updateProject({
          id: project.id,
          name: name.trim(),
          description: description.trim(),
          icon,
          slug: slug.trim(),
          ...(!sameIds(committedTagIds, project.tagIds ?? []) ? { tagIds: committedTagIds } : {}),
        }),
      ).unwrap();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="General" />

      <form onSubmit={handleSubmit} className="space-y-6">
        <SettingGroup>
          <SettingRow title="Project name" htmlFor="project-name" stackOnMobile>
            <Input
              type="text"
              id="project-name"
              placeholder="e.g. Product Launch Q2"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isSubmitting}
              className="sm:w-64 lg:w-96"
            />
          </SettingRow>

          <SettingRow
            title="Slug"
            htmlFor="project-slug"
            description={`Task IDs start with it, like ${slug || "PROD"}-123. A new slug changes every task ID.`}
            stackOnMobile
          >
            <Input
              type="text"
              id="project-slug"
              placeholder="e.g. PROD"
              value={slug}
              maxLength={5}
              onChange={(e) => setSlug(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
              disabled={isSubmitting}
              className="font-mono sm:w-32"
            />
          </SettingRow>

          <SettingRow title="Icon" stackOnMobile>
            <div className="grid w-fit grid-cols-6 gap-2">
              {ICON_OPTIONS.map((iconName) => (
                <button
                  key={iconName}
                  type="button"
                  aria-label={iconName}
                  aria-pressed={icon === iconName}
                  disabled={isSubmitting}
                  onClick={() => setIcon(iconName)}
                  className={cn(
                    "focus-ring rounded-md p-2 transition-shadow duration-150",
                    icon === iconName
                      ? "bg-primary/5 text-primary shadow-edge-primary"
                      : "text-muted-foreground shadow-edge hover:text-foreground hover:shadow-edge-strong",
                  )}
                >
                  <ProjectIcon icon={iconName} size={20} weight="duotone" />
                </button>
              ))}
            </div>
          </SettingRow>

          <SettingRow
            title="Description"
            htmlFor="project-description"
            below={
              <Textarea
                id="project-description"
                placeholder="What is this project about?"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={isSubmitting}
                rows={3}
              />
            }
          />

          <SettingRow
            title="Tags"
            below={
              <TagPicker
                key={project.id}
                ref={tagPickerRef}
                selectedTagIds={tagIds}
                onChange={setTagIds}
                onPendingChange={setHasPendingTag}
                disabled={isSubmitting}
                placeholder="Add a tag"
              />
            }
          />
        </SettingGroup>

        <SettingsFooter
          saving={isSubmitting}
          disabled={!name.trim() || (!isDirty && !hasPendingTag)}
        >
          {saved && (
            <span className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
              <Check size={16} weight="bold" />
              Saved
            </span>
          )}
        </SettingsFooter>
      </form>
    </PageContainer>
  );
}
