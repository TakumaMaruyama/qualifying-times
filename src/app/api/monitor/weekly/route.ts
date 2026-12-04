import { authorizeWeeklyRequest } from "@/lib/weekly-auth";
import { submitWeeklyReport } from "@/lib/weekly-monitor-service";
import { WeeklyReportError, weeklyReportSchema } from "@/lib/weekly-monitor-store.mjs";

export const runtime = "nodejs";

const maxReportBytes = 64_000;
const reply = (value: unknown, status = 200, retry = false) => Response.json(value, {
  status,
  headers: { "Cache-Control": "no-store", ...(retry ? { "Retry-After": "2" } : {}) },
});

async function readReportBody(request: Request): Promise<unknown> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > maxReportBytes) {
        await reader.cancel();
        return null;
      }
      pieces.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(pieces).toString("utf8"));
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeWeeklyRequest(request);
    if (!auth) return reply({ error: "Unauthorized." }, 401);
    if (auth.eventName !== "workflow_dispatch") {
      return reply({ error: "GitHub reports require a manually dispatched trial." }, 403);
    }
    const input = weeklyReportSchema.safeParse(await readReportBody(request));
    if (!input.success) return reply({ error: "Invalid weekly report." }, 400);
    if (input.data.runId !== auth.runId || input.data.runAttempt !== auth.runAttempt) {
      return reply({ error: "The report does not belong to this authenticated run." }, 403);
    }
    const result = await submitWeeklyReport(input.data, "trial");
    if ("status" in result && result.status === "pending") return reply(result, 202, true);
    return reply(result);
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid weekly report." }, 400);
    if (error instanceof WeeklyReportError) {
      return reply({ error: error.message, code: error.code },
        error.code === "invalid" ? 400 : error.code === "busy" ? 503 : 409, error.code === "busy");
    }
    console.error("Weekly monitor request failed", error);
    return reply({ error: "Weekly report temporarily unavailable." }, 503, true);
  }
}
