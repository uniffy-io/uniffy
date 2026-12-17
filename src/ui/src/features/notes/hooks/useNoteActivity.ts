import { useEffect, useState } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { fetchNoteActivity } from "@/features/notes/store/notesThunks";

/**
 * Server counts of readable notes updated per day, aligned with `dayStarts`; null until they
 * arrive or when the request fails. A change of `refreshKey` asks again.
 */
export function useNoteActivity(dayStarts: readonly Date[], refreshKey: number): number[] | null {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const daysKey = dayStarts.map((day) => day.getTime()).join(",");
  const [result, setResult] = useState<{ key: string; counts: number[] | null } | null>(null);

  useEffect(() => {
    if (!organizationId || dayStarts.length === 0) return;
    let current = true;
    const key = `${organizationId}|${daysKey}`;
    void dispatch(fetchNoteActivity([...dayStarts])).then((action) => {
      if (current && fetchNoteActivity.fulfilled.match(action)) {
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
