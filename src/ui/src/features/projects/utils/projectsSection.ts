export const PORTFOLIO_PATH = "/projects/portfolio";
export const MY_TIME_PATH = "/projects/time";
export const APPROVALS_PATH = "/projects/time?tab=approvals";

export type ProjectsSection = "portfolio" | "time" | "approvals" | "project";

/** Which sidebar row a projects route belongs to; every route without its own row is a project's. */
export function projectsSection(pathname: string, search: string): ProjectsSection {
  if (pathname === PORTFOLIO_PATH) return "portfolio";
  if (pathname.startsWith(`${MY_TIME_PATH}/review/`)) return "approvals";
  if (pathname === MY_TIME_PATH) {
    return new URLSearchParams(search).get("tab") === "approvals" ? "approvals" : "time";
  }
  return "project";
}
