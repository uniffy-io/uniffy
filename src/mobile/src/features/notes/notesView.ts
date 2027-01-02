import { onAuthBoundary } from "@core/auth/sessionEvents";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import type { TreeOrder } from "@features/notes/noteTree";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

type NotesView = {
  gridMode: boolean;
  /** The root starts with what was edited last, a folder with its folders. */
  rootOrder: TreeOrder;
  folderOrder: TreeOrder;
};

const DEFAULT_VIEW: NotesView = { gridMode: false, rootOrder: "recent", folderOrder: "tree" };

const view = createValueStore(DEFAULT_VIEW);
onAuthBoundary(() => view.set(DEFAULT_VIEW));

// The server pages every list in one of these orders. By name keeps folders first, the same
// ordering the files domain uses.
const SORTS: { key: TreeOrder; label: string }[] = [
  { key: "recent", label: "Last edited" },
  { key: "tree", label: "Name, folders first" },
];

/** How notes are listed. Every folder is a screen of its own, and all of them share the choice. */
export function useNotesView(place: "root" | "folder") {
  const current = useStoreValue(view);
  const orderKey = place === "root" ? "rootOrder" : "folderOrder";
  const order = current[orderKey];
  const change = (next: Partial<NotesView>) => view.set({ ...view.get(), ...next });

  const menu: HeaderMenuSection[] = [
    {
      title: "Sort by",
      items: SORTS.map((sort) => ({
        key: `sort-${sort.key}`,
        label: sort.label,
        selected: order === sort.key,
        onPress: () => change({ [orderKey]: sort.key }),
      })),
    },
    {
      title: "View as",
      items: [
        {
          key: "view-list",
          label: "List",
          icon: HEADER_ICONS.viewList,
          selected: !current.gridMode,
          onPress: () => change({ gridMode: false }),
        },
        {
          key: "view-grid",
          label: "Grid",
          icon: HEADER_ICONS.viewGrid,
          selected: current.gridMode,
          onPress: () => change({ gridMode: true }),
        },
      ],
    },
  ];
  return { gridMode: current.gridMode, order, menu };
}
