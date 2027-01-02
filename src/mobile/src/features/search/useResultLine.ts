import { useMemo } from "react";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { useTaskLabels } from "@features/projects/useTaskLabels";
import { resultLabel } from "@features/search/searchResult";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { previewText } from "@shared/lib/previewText";
import { useLiveNames } from "@shared/mentions/mentionStore";

/** The second line of a result: what it is, or the key and project of a task, then its text. */
export function useResultLine(
  results: readonly SerializedSearchResult[] | undefined,
): (item: SerializedSearchResult) => string {
  const taskIds = useMemo(
    () => (results ?? []).flatMap((item) => (item.type === SearchResultType.TASK ? [item.id] : [])),
    [results],
  );
  const tasks = useTaskLabels(taskIds);
  const liveNames = useLiveNames((results ?? []).map((item) => item.description));
  return (item) => {
    const task = tasks[item.id];
    const place = [task?.code, task?.projectName].filter(Boolean).join(", ");
    const text = previewText(liveNames(item.description ?? ""), item.title);
    return [place || resultLabel(item), text].filter(Boolean).join(" \u00b7 ");
  };
}
