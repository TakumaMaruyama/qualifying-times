const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const JST_OFFSET_MS = 9 * HOUR_MS;
const WEEKLY_START_MS = 9 * HOUR_MS;

export function getWeeklyWindow(now = new Date()) {
  const inJst = new Date(now.getTime() + JST_OFFSET_MS);
  const daysSinceMonday = (inJst.getUTCDay() + 6) % 7;
  const mondayJst = Date.UTC(inJst.getUTCFullYear(), inJst.getUTCMonth(), inJst.getUTCDate() - daysSinceMonday);
  const monday = mondayJst - JST_OFFSET_MS;
  return {
    weekKey: new Date(mondayJst).toISOString().slice(0, 10),
    scheduledAt: new Date(monday + WEEKLY_START_MS).toISOString(),
    deadlineAt: new Date(monday + 10 * HOUR_MS).toISOString(),
    nextScheduledAt: new Date(monday + 7 * DAY_MS + WEEKLY_START_MS).toISOString(),
  };
}

export type WeeklyHealthHistory = {
  latest: {
    weekKey: string;
    status: "collecting" | "complete" | "incomplete" | "superseded";
    startedAt: string;
    finishedAt: string | null;
  } | null;
  lastSuccessAt: string | null;
  lastSuccessWeek: string | null;
};

export type WeeklyMonitorHealth = ReturnType<typeof getWeeklyWindow> & {
  status: "unconnected" | "unavailable" | "scheduled" | "running" | "ok" | "incomplete" | "missed";
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  completedLate: boolean;
};

export function resolveWeeklyHealth(history: WeeklyHealthHistory | null, production: boolean, now = new Date()): WeeklyMonitorHealth {
  const window = getWeeklyWindow(now);
  const deadline = Date.parse(window.deadlineAt);
  const latest = history?.latest?.weekKey === window.weekKey ? history.latest : null;
  const completed = history?.lastSuccessWeek === window.weekKey && history.lastSuccessAt;
  let status: WeeklyMonitorHealth["status"];
  if (!production) status = "unconnected";
  else if (!history) status = "unavailable";
  else if (latest?.status === "incomplete") status = "incomplete";
  else if (completed) status = "ok";
  else if (now.getTime() >= deadline) status = "missed";
  else status = latest?.status === "collecting" ? "running" : "scheduled";

  return {
    ...window,
    status,
    lastRunAt: history?.latest?.finishedAt ?? history?.latest?.startedAt ?? null,
    lastSuccessAt: history?.lastSuccessAt ?? null,
    completedLate: Boolean(completed && Date.parse(completed) > deadline),
  };
}
