import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import { ChartPieSlice, Clock, SealCheck, type Icon } from "@phosphor-icons/react";
import { useAppSelector } from "@/app/hooks";
import { selectReviewEligibility, selectTimePolicy } from "@/features/projects/store/timeSlice";
import {
  APPROVALS_PATH,
  MY_TIME_PATH,
  PORTFOLIO_PATH,
  projectsSection,
  type ProjectsSection,
} from "@/features/projects/utils/projectsSection";

export interface ProjectsDestination {
  id: Exclude<ProjectsSection, "project">;
  label: string;
  icon: Icon;
  to: string;
}

/** The pages beside the project list, and which of them (or which project) is open. */
export function useProjectsNav(): {
  section: ProjectsSection;
  destinations: ProjectsDestination[];
} {
  const { pathname, search } = useLocation();
  const policy = useAppSelector(selectTimePolicy);
  const { eligible } = useAppSelector(selectReviewEligibility);
  const tracksTime = policy?.enabled ?? true;
  const reviewsTime = tracksTime && (policy?.approvalsEnabled ?? false) && eligible;

  const destinations = useMemo(() => {
    const rows: ProjectsDestination[] = [
      { id: "portfolio", label: "Portfolio", icon: ChartPieSlice, to: PORTFOLIO_PATH },
    ];
    if (tracksTime) rows.push({ id: "time", label: "My time", icon: Clock, to: MY_TIME_PATH });
    if (reviewsTime) {
      rows.push({ id: "approvals", label: "Approvals", icon: SealCheck, to: APPROVALS_PATH });
    }
    return rows;
  }, [tracksTime, reviewsTime]);

  const routed = projectsSection(pathname, search);
  // My time answers an approvals link for someone with nobody to review.
  const section = routed === "approvals" && !reviewsTime ? "time" : routed;
  return { section, destinations };
}
