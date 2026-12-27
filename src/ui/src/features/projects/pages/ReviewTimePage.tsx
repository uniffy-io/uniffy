import { useParams, useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { effectiveDayKey } from "@/shared/utils/dateFormatting";
import { ReviewWeek } from "@/features/projects/components/time/ReviewWeek";

export function ReviewTimePage() {
  useDocumentTitle("Review time");
  const { userId = "" } = useParams<{ userId: string }>();
  const [searchParams] = useSearchParams();
  const day = searchParams.get("day") || effectiveDayKey(new Date());

  return <ReviewWeek key={`${userId}:${day}`} userId={userId} initialDay={day} />;
}
