import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/monitor/weekly/route";

const { authorize, submit, notify } = vi.hoisted(() => ({
  authorize: vi.fn(), submit: vi.fn(), notify: vi.fn(),
}));
vi.mock("@/db/client", () => ({ pool: {} }));
vi.mock("@/lib/weekly-auth", () => ({ authorizeWeeklyRequest: authorize }));
vi.mock("@/lib/weekly-monitor-service", () => ({ submitWeeklyReport: submit }));
vi.mock("@/lib/monitor-notifications.mjs", () => ({ sendMonitorNotifications: notify }));

const identity = { repositoryId: "1", repositoryOwnerId: "2", runId: "100", runAttempt: 1, eventName: "workflow_dispatch" };
const finish = { runId: "100", runAttempt: 1, phase: "finish", sources: [] };

const send = (value: unknown) => POST(new Request("http://localhost/api/monitor/weekly", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
}));

describe("weekly report endpoint", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("STANDARDS_WEEKLY_MODE", "production");
    authorize.mockResolvedValue(identity);
    submit.mockImplementation(async (_input, mode) => ({ mode, status: "complete" }));
    notify.mockResolvedValue({ status: "sent", sent: 1, pending: 0 });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("ignores unauthenticated requests and rejects claims that identify a different run or attempt", async () => {
    authorize.mockResolvedValueOnce(null);
    expect((await send(finish)).status).toBe(401);
    expect((await send({ ...finish, runId: "101" })).status).toBe(403);
    expect((await send({ ...finish, runAttempt: 2 })).status).toBe(403);
    expect(submit).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("rejects source data other than ID, status and fingerprint and bounds the request body", async () => {
    const rawSourceValues = { ...finish, phase: "report", sources: [{
      id: "japan-open-2026", status: "ok", fingerprint: "a".repeat(64), times: [20010],
      url: "https://example.org",
    }] };
    expect((await send(rawSourceValues)).status).toBe(400);
    expect((await send({ ...finish, overLimit: "x".repeat(64_001) })).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps manual runs in trial even when production is configured", async () => {
    const response = await send(finish);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode: "trial", status: "complete" });
    expect(submit).toHaveBeenCalledWith(finish, "trial");
    expect(notify).not.toHaveBeenCalled();
  });

  it("rejects GitHub scheduled reports before any execution or notification work", async () => {
    authorize.mockResolvedValue({ ...identity, eventName: "schedule" });
    expect((await send({ ...finish, phase: "report" })).status).toBe(403);
    expect((await send(finish)).status).toBe(403);
    expect(submit).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});
