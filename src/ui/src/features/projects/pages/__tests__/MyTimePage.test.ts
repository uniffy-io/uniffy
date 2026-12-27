import { beforeEach, expect, it, vi } from "vitest";
import type { RootState } from "@/app/store";
import { ApprovalsInbox } from "@/features/projects/components/time/ApprovalsInbox";
import { MyTimeWeek } from "@/features/projects/components/time/MyTimeWeek";
import { MyTimePage } from "@/features/projects/pages/MyTimePage";
import { initialTimeState } from "@/features/projects/store/timeSlice";

const fixture = vi.hoisted(() => ({
  params: new URLSearchParams(),
  state: null as unknown as RootState,
  setSearchParams: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("react-router-dom", () => ({
  useSearchParams: () => [fixture.params, fixture.setSearchParams],
  useLocation: () => ({ pathname: "/projects/time", search: `?${fixture.params}` }),
}));
vi.mock("@/app/hooks", () => ({
  useAppSelector: (select: (state: RootState) => unknown) => select(fixture.state),
}));
vi.mock("@/shared/hooks/useDocumentTitle", () => ({ useDocumentTitle: () => {} }));
vi.mock("@/features/projects/components/time/MyTimeWeek", () => ({ MyTimeWeek: () => null }));
vi.mock("@/features/projects/components/time/ApprovalsInbox", () => ({
  ApprovalsInbox: () => null,
}));

function open(params: string) {
  fixture.params = new URLSearchParams(params);
  return MyTimePage();
}

const reviewer = {
  time: {
    ...initialTimeState,
    policy: { enabled: true, approvalsEnabled: true },
    reviewEligibility: { eligible: true, loaded: true, loading: false },
  },
} as unknown as RootState;

beforeEach(() => {
  fixture.state = { time: initialTimeState } as RootState;
});

it("updates the visible week from notification URLs without discarding week drafts", () => {
  const current = open("day=2026-10-26");
  const historical = open("day=2026-10-19");
  expect(historical.props.day).toBe("2026-10-19");
  expect(historical.type).toBe(current.type);
  expect(historical.key).toBe(current.key);
});

it("stores week navigation in the return URL and restores it on remount", () => {
  open("tab=week").props.onDayChange("2026-10-26");
  const [params, options] = fixture.setSearchParams.mock.lastCall!;
  expect(params.get("tab")).toBe("week");
  expect(params.get("day")).toBe("2026-10-26");
  expect(options).toEqual({ replace: true });
  expect(open(params.toString()).props.day).toBe("2026-10-26");
});

it("passes changed notification periods to the still-visible approvals inbox", () => {
  fixture.state = reviewer;
  const current = open("tab=approvals&period=2026-10-26");
  const historical = open("tab=approvals&period=2026-10-19");
  expect(current.type).toBe(ApprovalsInbox);
  expect(historical.type).toBe(current.type);
  expect(historical.props.initialDay).toBe("2026-10-19");
});

it("answers an approvals link with the week for someone who reviews nobody", () => {
  expect(open("tab=approvals").type).toBe(MyTimeWeek);
});
