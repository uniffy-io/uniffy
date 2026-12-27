import { useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { effectiveDayKey } from "@/shared/utils/dateFormatting";
import { ApprovalsInbox } from "@/features/projects/components/time/ApprovalsInbox";
import { MyTimeWeek } from "@/features/projects/components/time/MyTimeWeek";
import { useProjectsNav } from "@/features/projects/hooks/useProjectsNav";

export function MyTimePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { section } = useProjectsNav();
  const today = effectiveDayKey(new Date());
  const showApprovals = section === "approvals";
  useDocumentTitle(showApprovals ? "Approvals" : "My time");

  if (showApprovals) return <ApprovalsInbox initialDay={searchParams.get("period") || today} />;
  return (
    <MyTimeWeek
      day={searchParams.get("day") || today}
      onDayChange={(day) => {
        const params = new URLSearchParams(searchParams);
        params.set("day", day);
        setSearchParams(params, { replace: true });
      }}
    />
  );
}
