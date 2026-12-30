import type { ViewDefinition } from "@/features/projects/types/views";
import type { TimeReportState } from "@/features/projects/types/time";

export interface LoadingState {
  projects: boolean;
  creating: boolean;
  /** ID of item being updated. */
  updating: string | null;
  /** ID of item being deleted. */
  deleting: string | null;
}

export interface ErrorState {
  projects: string | null;
  general: string | null;
}

export interface HistoryEntry {
  id: string;
  actionType: string;
  taskId: string;
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  timestamp: number;
  description: string;
}

/** Pixels by table column key. */
export type ColumnWidths = Readonly<Record<string, number>>;

/** Unsaved view definitions by project and view, because view ids repeat across projects. */
export type ViewDrafts = Record<string, Record<string, ViewDefinition>>;

export interface ProjectsUiState {
  /** Last opened view per project id. */
  activeViewIds: Record<string, string>;
  timeReportStates: Record<string, TimeReportState>;
  /** Personal tab order per project, independent of shared view definitions. */
  viewTabOrder: Record<string, string[]>;
  viewDrafts: ViewDrafts;
  viewSaveRequests: Record<string, Record<string, string>>;
  /** Expanded parent rows of the table outline per project; row state, never part of a view. */
  outlineExpanded: Record<string, string[]>;
  /** Column widths this person dragged, by project, view and column key; never part of a view. */
  columnWidths: Record<string, Record<string, ColumnWidths>>;

  selectedTaskId: string | null;
  selectedTaskIds: string[];

  isDetailPanelOpen: boolean;
  isSidebarOpen: boolean;
  /** Transient: phones show the tree in a drawer, shut until asked for. */
  isSidebarDrawerOpen: boolean;
  sidebarWidth: number;

  isCreateProjectModalOpen: boolean;
  isCreateTaskModalOpen: boolean;

  editingCell: { taskId: string; fieldId: string } | null;

  focusedCell: { taskId: string; fieldId: string } | null;

  /** Transient: a search never belongs to a view and never makes one dirty. */
  searchQuery: string;

  /** Transient: the visible task order of the open view, which the full task page walks. */
  taskNavigationOrder: string[];

  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
}

export const initialProjectsUiState: ProjectsUiState = {
  activeViewIds: {},
  timeReportStates: {},
  viewTabOrder: {},
  viewDrafts: {},
  viewSaveRequests: {},
  outlineExpanded: {},
  columnWidths: {},

  selectedTaskId: null,
  selectedTaskIds: [],

  isDetailPanelOpen: false,
  isSidebarOpen: true,
  isSidebarDrawerOpen: false,
  sidebarWidth: 280,

  isCreateProjectModalOpen: false,
  isCreateTaskModalOpen: false,

  editingCell: null,

  focusedCell: null,

  searchQuery: "",

  taskNavigationOrder: [],

  undoStack: [],
  redoStack: [],
};
