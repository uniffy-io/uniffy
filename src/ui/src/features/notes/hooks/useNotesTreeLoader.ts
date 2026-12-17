import { useEffect } from "react";
import { createSelector } from "@reduxjs/toolkit";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import type { RootState } from "@/app/store";
import { loadTreeBranch } from "@/features/notes/store/notesTreeThunks";
import {
  MAX_CONCURRENT_BRANCH_LOADS,
  branchesToLoad,
  countLoadingBranches,
} from "@/features/notes/store/notesTreeModel";

/** Branches on screen still to load, after as many as may start now; a string so an unchanged
 * plan does not re-render. */
const selectLoadPlan = createSelector(
  [
    (state: RootState) => state.notesTree.nodes,
    (state: RootState) => state.notesTree.branches,
    (state: RootState) => state.notesTree.expandedNodes,
  ],
  (nodes, branches, expandedNodes) => {
    const free = MAX_CONCURRENT_BRANCH_LOADS - countLoadingBranches({ branches });
    if (free <= 0) return "";
    return branchesToLoad({ nodes, branches }, new Set(expandedNodes)).slice(0, free).join("\n");
  },
);

/** Loads the first page of every expanded section and folder the sidebar shows, a few at a time,
 * including the ones a restored expansion or a reveal opened. */
export function useNotesTreeLoader(): void {
  const dispatch = useAppDispatch();
  const plan = useAppSelector(selectLoadPlan);

  useEffect(() => {
    if (!plan) return;
    for (const key of plan.split("\n")) void dispatch(loadTreeBranch({ key }));
  }, [plan, dispatch]);
}
