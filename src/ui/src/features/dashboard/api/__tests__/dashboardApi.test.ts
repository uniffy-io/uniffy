import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskMetric } from "@uniffy/proto/projects/v1/metrics_pb";
import type { WidgetFilters } from "@/features/dashboard/types";

const { getTaskMetrics } = vi.hoisted(() => ({ getTaskMetrics: vi.fn() }));

vi.mock("@/config/api", () => ({ unaryTransport: {} }));
vi.mock("@connectrpc/connect", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createClient: () => ({ getTaskMetrics }),
}));

const { MAX_METRIC_QUERIES, dashboardApi } = await import("@/features/dashboard/api/dashboardApi");

const filters: WidgetFilters = {
  projects: "all",
  projectIds: [],
  people: "me",
  sprint: "any",
};
const result = (total: number, failed = false) => ({
  total,
  failed,
  items: [],
  workload: [],
  statusByProject: [],
  bugTrend: [],
  sprints: [],
  activity: [],
});

type Request = { organizationId: string; timeZone: string; queries: { metric: TaskMetric }[] };
const requests = () => getTaskMetrics.mock.calls.map(([request]) => request as Request);

beforeEach(() => {
  getTaskMetrics.mockReset();
  getTaskMetrics.mockImplementation((request: Request) =>
    Promise.resolve({
      results: request.queries.map((query) => result(query.metric)),
      projects: [{ id: "p1", name: "Platform", slug: "PLAT" }],
    }),
  );
});

describe("task metrics of one dashboard", () => {
  it("travel as one request and each widget gets its own answer", async () => {
    const [overdue, workload] = await Promise.all([
      dashboardApi.getTaskMetrics("org", "overdue", filters, "UTC", 8),
      dashboardApi.getTaskMetrics("org", "workload", filters, "UTC"),
    ]);

    expect(requests()).toHaveLength(1);
    expect(requests()[0].queries.map((query) => query.metric)).toEqual([
      TaskMetric.OVERDUE,
      TaskMetric.WORKLOAD,
    ]);
    expect(overdue.total).toBe(TaskMetric.OVERDUE);
    expect(workload.total).toBe(TaskMetric.WORKLOAD);
    expect(workload.projects).toEqual({ p1: { name: "Platform", slug: "PLAT" } });
  });

  it("never mix organizations or time zones", async () => {
    await Promise.all([
      dashboardApi.getTaskMetrics("org-a", "overdue", filters, "UTC"),
      dashboardApi.getTaskMetrics("org-b", "overdue", filters, "UTC"),
      dashboardApi.getTaskMetrics("org-a", "overdue", filters, "Europe/Sofia"),
    ]);

    expect(requests().map((request) => [request.organizationId, request.timeZone])).toEqual([
      ["org-a", "UTC"],
      ["org-b", "UTC"],
      ["org-a", "Europe/Sofia"],
    ]);
  });

  it("split when there are more than one request may carry", async () => {
    await Promise.all(
      Array.from({ length: MAX_METRIC_QUERIES + 1 }, () =>
        dashboardApi.getTaskMetrics("org", "overdue", filters, "UTC"),
      ),
    );

    expect(requests().map((request) => request.queries.length)).toEqual([MAX_METRIC_QUERIES, 1]);
  });

  it("fail only the widget whose query failed", async () => {
    getTaskMetrics.mockResolvedValue({ results: [result(4), result(0, true)], projects: [] });

    const [overdue, blocked] = await Promise.allSettled([
      dashboardApi.getTaskMetrics("org", "overdue", filters, "UTC"),
      dashboardApi.getTaskMetrics("org", "blocked", filters, "UTC"),
    ]);

    expect(overdue).toMatchObject({ status: "fulfilled", value: { total: 4 } });
    expect(blocked.status).toBe("rejected");
  });

  it("fail every widget when the request fails, and the next request is a new one", async () => {
    getTaskMetrics.mockRejectedValueOnce(new Error("offline"));

    const failed = await Promise.allSettled([
      dashboardApi.getTaskMetrics("org", "overdue", filters, "UTC"),
      dashboardApi.getTaskMetrics("org", "workload", filters, "UTC"),
    ]);
    expect(failed.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);

    const retried = await dashboardApi.getTaskMetrics("org", "overdue", filters, "UTC");
    expect(retried.total).toBe(TaskMetric.OVERDUE);
  });
});
