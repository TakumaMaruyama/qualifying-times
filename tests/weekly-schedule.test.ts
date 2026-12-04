import { describe, expect, it } from "vitest";

import { getWeeklyWindow, resolveWeeklyHealth, type WeeklyHealthHistory } from "@/lib/weekly-schedule";

const beforeDeadline = new Date("2026-12-07T00:59:59.999Z");
const deadline = new Date("2026-12-07T01:00:00.000Z");
const history: WeeklyHealthHistory = {
  latest: null,
  lastSuccessAt: "2026-11-29T22:30:00.000Z",
  lastSuccessWeek: "2026-11-30",
};

describe("weekly monitor schedule in Japan", () => {
  it("rolls over on Monday at midnight JST and returns the Monday 07:17/10:00 boundaries", () => {
    expect(getWeeklyWindow(new Date("2026-12-06T14:59:59.999Z")).weekKey).toBe("2026-11-30");
    expect(getWeeklyWindow(new Date("2026-12-06T15:00:00.000Z"))).toEqual({
      weekKey: "2026-12-07",
      scheduledAt: "2026-12-06T22:17:00.000Z",
      deadlineAt: "2026-12-07T01:00:00.000Z",
      nextScheduledAt: "2026-12-13T22:17:00.000Z",
    });
  });

  it("distinguishes trial deployment, DB outages, delay, missing and incomplete runs", () => {
    const running: WeeklyHealthHistory = {
      ...history,
      latest: { weekKey: "2026-12-07", status: "collecting", startedAt: "2026-12-06T22:19:00.000Z", finishedAt: null },
    };
    expect(resolveWeeklyHealth(history, false, deadline).status).toBe("unconnected");
    expect(resolveWeeklyHealth(null, true, deadline).status).toBe("unavailable");
    expect(resolveWeeklyHealth(history, true, beforeDeadline).status).toBe("scheduled");
    expect(resolveWeeklyHealth(running, true, beforeDeadline).status).toBe("running");
    expect(resolveWeeklyHealth(history, true, deadline).status).toBe("missed");
    expect(resolveWeeklyHealth(running, true, deadline).status).toBe("missed");
    expect(resolveWeeklyHealth({
      ...running, latest: { ...running.latest!, status: "incomplete", finishedAt: deadline.toISOString() },
    }, true, deadline).status).toBe("incomplete");
  });

  it("keeps the previous success while the current week is missing and recognizes a late recovery", () => {
    expect(resolveWeeklyHealth(history, true, deadline)).toMatchObject({
      status: "missed", lastSuccessAt: "2026-11-29T22:30:00.000Z", completedLate: false,
    });
    expect(resolveWeeklyHealth({
      ...history, lastSuccessWeek: "2026-12-07", lastSuccessAt: "2026-12-07T01:05:00.000Z",
    }, true, new Date("2026-12-07T01:06:00.000Z"))).toMatchObject({ status: "ok", completedLate: true });
  });
});
