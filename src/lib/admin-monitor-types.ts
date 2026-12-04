import type { EditionState, PublicRevisionEvidence, RevisionDiff, RevisionScope, StandardRevisionSummary } from "@/lib/standard-revisions";
import type { MonitorAdminStatus } from "@/lib/monitor-runner.mjs";
import type { WeeklyMonitorHealth } from "@/lib/weekly-schedule";

export type MonitorOverview = Omit<MonitorAdminStatus, "health"> & {
  editions: EditionState[];
  health: WeeklyMonitorHealth;
  notificationConfigured: boolean;
};

export type MonitorEditionDetail = {
  edition: EditionState;
  revisions: StandardRevisionSummary[];
  holdRows: Array<RevisionScope & { id: string }>;
  revision: {
    id: string;
    createdAt: string;
    effectiveOn: string | null;
    origin: string;
    reason: string;
    status: StandardRevisionSummary["status"];
    rowCount: number;
    evidence: Array<PublicRevisionEvidence & { id: string; saved: boolean; verified: boolean; official: boolean; inherited: boolean }>;
    diff: RevisionDiff;
  } | null;
};
