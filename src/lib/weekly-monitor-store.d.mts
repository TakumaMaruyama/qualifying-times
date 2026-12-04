import type { Pool } from "pg";
import type { ZodType } from "zod";

export type WeeklyMode = "trial" | "production";
export type WeeklyRunStatus = "collecting" | "complete" | "incomplete" | "superseded";
export type WeeklyReportedSource =
  | { id: string; status: "ok"; fingerprint: string }
  | { id: string; status: "failed" };

export type WeeklyReport = {
  runId: string;
  runAttempt: number;
  phase: "report" | "retry" | "verify" | "finish";
  sources: WeeklyReportedSource[];
};
export const weeklyReportSchema: ZodType<WeeklyReport>;

export type WeeklyHealthHistory = {
  latest: { weekKey: string; status: WeeklyRunStatus; startedAt: string; finishedAt: string | null } | null;
  lastSuccessAt: string | null;
  lastSuccessWeek: string | null;
};

type VerifyOutput = {
  status: string;
  checkId?: string | null;
  outcome?: string;
  fingerprint?: string;
  code?: string;
  recheckAfterObservation?: boolean;
};
type WeeklyResponse =
  | { mode: WeeklyMode; changedSourceIds: string[]; retrySourceIds: string[] }
  | { mode: WeeklyMode; sourceId: string; status: "verified" | "mismatch" | "failed" | "pending"; outcome?: string | null; code?: string | null }
  | { mode: WeeklyMode; status: WeeklyRunStatus; weekKey: string; sourceCount: number; verifiedCount: number; unchangedCount: number; failedCount: number; failedSourceIds: string[] };

export class WeeklyReportError extends Error {
  readonly code: "invalid" | "conflict" | "busy";
  constructor(code: "invalid" | "conflict" | "busy", message: string);
}

export function createWeeklyMonitorService(pool: Pool, options: {
  sourceIds: string[];
  verifySource: (sourceId: string, expectedFingerprint: string, options: {
    mode: WeeklyMode; observationOnly: boolean;
  }) => Promise<VerifyOutput>;
}): {
  submitWeeklyReport(input: WeeklyReport, mode: "trial"): Promise<WeeklyResponse>;
  submitWeeklyReport(input: WeeklyReport, mode: "production", authority: { runCreatedAt: string }): Promise<WeeklyResponse>;
  getWeeklyHealthHistory(): Promise<WeeklyHealthHistory>;
};
