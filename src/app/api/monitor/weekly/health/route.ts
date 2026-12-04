import { NextResponse } from "next/server";

import { getWeeklyMonitorHealth } from "@/lib/weekly-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// An independent monitor checks this public, read-only endpoint at the weekly deadline.
export async function GET() {
  const health = await getWeeklyMonitorHealth();
  const healthy = health.status === "ok" || health.status === "scheduled" || health.status === "running";
  return NextResponse.json({
    status: health.status,
    week: health.weekKey,
    scheduledAt: health.scheduledAt,
    deadlineAt: health.deadlineAt,
    lastSuccessAt: health.lastSuccessAt,
    completedLate: health.completedLate,
  }, { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
