export { notesApi } from "@/features/notes/api/notesApi";

export { NotesSidebar } from "@/features/notes/components/sidebar/NotesSidebar";
export { NotesEditor } from "@/features/notes/components/editor/NotesEditor";
export { NotesLayout } from "@/features/notes/components/NotesLayout";
export { NotesMetadataPanel } from "@/features/notes/components/metadata/NotesMetadataPanel";
export { CrepeEditor } from "@/components/editor/CrepeEditor";
export { MarkdownSplitEditor } from "@/features/notes/components/editor/MarkdownSplitEditor";
export { ReadOnlyViewer } from "@/features/notes/components/editor/ReadOnlyViewer";
export { EditorHeader } from "@/features/notes/components/editor/EditorHeader";

export { NotesPage } from "@/features/notes/pages/NotesPage";

export { notesReducer } from "@/features/notes/store/notesSlice";
export { notesTreeReducer } from "@/features/notes/store/notesTreeSlice";
export { editorReducer } from "@/features/notes/store/editorSlice";

export {
  setNotes,
  setNote,
  removeNote,
  setCurrentNote,
  addTab,
  removeTab,
  setActiveTab,
  setLoading,
  setLoadingNoteId,
  setError,
  clearError,
  clearNotes,
} from "@/features/notes/store/notesSlice";

export {
  toggleNodeExpanded,
  expandNode,
  expandAll,
  collapseAll,
  setSelectedNode,
  refreshNotesTree,
} from "@/features/notes/store/notesTreeSlice";

export {
  setEditorMode,
  toggleMarkdownPreview,
  setShowMarkdownPreview,
  setFontSize,
  setLineHeight,
  setSpellCheck,
  toggleSidebar,
  setSidebarOpen,
  toggleMetadataPanel,
  setMetadataPanelOpen,
  setMetadataPanelWidth,
  setMetadataPanelTab,
} from "@/features/notes/store/editorSlice";

export {
  fetchNote,
  createNote,
  updateNote,
  deleteNote,
  restoreNote,
  moveNote,
  copyNote,
} from "@/features/notes/store/notesSlice";

export { updateNoteIcon, fetchRecentNotes } from "@/features/notes/store/notesThunks";

export { useNoteLoader, useCurrentNote } from "@/features/notes/hooks/useNotesHooks";

export { useTreeStateSync } from "@/features/notes/hooks/useTreeStateSync";

export { buildBreadcrumbs } from "@/features/notes/utils/notesTreeUtils";
export type { BreadcrumbItem } from "@/features/notes/utils/notesTreeUtils";

export {
  CURATED_ICONS,
  COMMON_EMOJIS,
  getIconCategories,
  getIconsByCategory,
  isValidIconName,
  getIconComponent,
  ICON_COMPONENTS,
} from "@/features/notes/utils/noteIconConstants";
export type { NoteIcon } from "@/features/notes/utils/noteIconConstants";

export {
  renderNoteIcon,
  getIconByName,
  getIconSvgPaths,
  drawIconOnCanvas,
} from "@/features/notes/utils/noteIcons";

export { clearTreeState } from "@/features/notes/utils/treeStateStorage";

export type { TreeNode } from "@/features/notes/store/notesTreeSlice";
export type { EditorMode, MetadataPanelTab } from "@/features/notes/store/editorSlice";
