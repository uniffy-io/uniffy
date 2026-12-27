/** Title column cap, matched by the header's `max-w-64`. */
const TITLE_MAX = 256;
const TITLE_CHAR = 8.2;
const TAB_CHAR = 7.4;
/** An icon-only tab; touch layouts pad it to a 44px target. */
const TAB = 34;
const TOUCH_TAB = 46;
const DRAFT_ICONS = 100;

/** Px the bar needs beside its title and tabs before each part gets its room. */
const NEEDS = {
  singleRow: 385,
  sprint: 555,
  searchField: 690,
  toolNames: 785,
  roomy: 935,
  draftNames: 1115,
} as const;
const STACKED_NEED = 300;

interface HeaderContent {
  barWidth: number;
  projectName: string;
  viewNames: readonly string[];
  activeViewName: string;
  isDirty: boolean;
  touch: boolean;
}

export interface HeaderFit {
  /** Title and tools take a row each. */
  stacked: boolean;
  /** Room for the sprint and for the words on New task. */
  sprint: boolean;
  /** An open search field; without it search is a button. */
  searchField: boolean;
  toolNames: boolean;
  /** Room for the sprint's end date and a wider search. */
  roomy: boolean;
  draftNames: boolean;
  viewNames: "all" | "active" | "none";
}

/** What the project bar can spell out, estimated from its content so nothing depends on a render. */
export function headerFit({
  barWidth,
  projectName,
  viewNames,
  activeViewName,
  isDirty,
  touch,
}: HeaderContent): HeaderFit {
  const title = Math.min(TITLE_MAX, projectName.length * TITLE_CHAR);
  const activeName = activeViewName.length * TAB_CHAR;
  const allNames = viewNames.reduce((sum, name) => sum + name.length * TAB_CHAR + 6, 0);
  const tabs = viewNames.length * (touch ? TOUCH_TAB : TAB) + (isDirty ? DRAFT_ICONS : 0);
  const room = barWidth - title - tabs - activeName;
  const stacked = room < NEEDS.singleRow;
  const allFit = room + activeName - allNames >= NEEDS.roomy;
  const activeFits = !stacked || barWidth - tabs - activeName >= STACKED_NEED;
  return {
    stacked,
    sprint: room >= NEEDS.sprint,
    searchField: room >= NEEDS.searchField,
    toolNames: room >= NEEDS.toolNames,
    roomy: room >= NEEDS.roomy,
    draftNames: room >= NEEDS.draftNames,
    viewNames: allFit ? "all" : activeFits ? "active" : "none",
  };
}
