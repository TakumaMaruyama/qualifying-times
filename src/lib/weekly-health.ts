import "server-only";

import { getWeeklyHealthHistory } from "@/lib/weekly-monitor-service";
import { resolveWeeklyHealth } from "@/lib/weekly-schedule";

export async function getWeeklyMonitorHealth() {
  const production = process.env.STANDARDS_WEEKLY_MODE === "production";
  const history = await getWeeklyHealthHistory().catch(() => null);
  return resolveWeeklyHealth(history, production);
}
