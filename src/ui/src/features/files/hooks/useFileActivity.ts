import { useEffect, useState } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { fetchFileActivity, type SerializedFile } from "@/features/files/store/filesThunks";

/**
 * The refresh key for `useFileActivity` from a loaded page of files: null while the page has not
 * answered, then its rows and update times. Selectors rebuild the array whenever any file in the
 * store changes, so the array itself would ask again on every unrelated change.
 */
export function fileActivityKey(
  files: readonly Pick<SerializedFile, "id" | "updatedAt">[],
  loading: boolean,
): string | null {
  if (loading) return null;
  return files
    .map(({ id, updatedAt }) => `${id}@${updatedAt?.seconds ?? 0}.${updatedAt?.nanos ?? 0}`)
    .join(",");
}

/**
 * Server counts of files updated per day, aligned with `dayStarts`; null until they arrive or
 * when the request fails. A null `refreshKey` holds the request; a change of it asks again.
 */
export function useFileActivity(
  dayStarts: readonly Date[],
  refreshKey: string | null,
): number[] | null {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const daysKey = dayStarts.map((day) => day.getTime()).join(",");
  const [result, setResult] = useState<{ key: string; counts: number[] | null } | null>(null);

  useEffect(() => {
    if (!organizationId || dayStarts.length === 0 || refreshKey === null) return;
    let current = true;
    const key = `${organizationId}|${daysKey}`;
    void dispatch(fetchFileActivity([...dayStarts])).then((action) => {
      if (current && fetchFileActivity.fulfilled.match(action)) {
        setResult({ key, counts: action.payload });
      }
    });
    return () => {
      current = false;
    };
    // `daysKey` stands in for `dayStarts`, whose array identity changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, organizationId, daysKey, refreshKey]);

  return result?.key === `${organizationId}|${daysKey}` ? result.counts : null;
}
