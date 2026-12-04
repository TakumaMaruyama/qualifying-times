import type { Pool } from "pg";

export type MonitorArtifact = { body: Buffer; sha256: string; mediaType: string };
export type MonitorCheckResult = { status: "completed" | "queued" | "in_progress"; checkId?: string; outcome?: string; fingerprint?: string; code?: string };
export type MonitorAdminStatus = {
  sources: Array<{
    id: string; title: string; group: string; url: string; mode: "watch" | "shadow" | "eligible"; status: string;
    checkedAt: string | null; lastSuccessAt: string | null; message: string | null; editionId: string | null; revisionId: string | null;
    artifacts: Array<{ title: string; url: string; sha256: string; observedAt: string; archiveUrl: string }>;
  }>;
  alerts: Array<{
    id: string; sourceId: string; code: string; message: string; createdAt: string; notificationStatus: "sent" | "retry" | "pending";
    artifacts: Array<{ title: string; url: string; sha256: string; observedAt: string; archiveUrl: string }>;
  }>;
};
export function monitorObservationOnlyEnabled(): boolean;
export function createMonitorService(pool: Pool, options?: { fetcher?: typeof fetch; allowedAuto?: string[]; observeOnly?: boolean }): {
  enqueueMonitorCheck(sourceId: string, requestBy: string): Promise<MonitorCheckResult | null>;
  checkSource(source: { id: string; url: string; title: string }, options?: {
    expectedFingerprint?: string; force?: boolean; observeOnly?: boolean; trial?: boolean;
  }): Promise<MonitorCheckResult>;
  getMonitorAdminStatus(): Promise<MonitorAdminStatus>;
  getMonitorArtifact(id: string): Promise<MonitorArtifact | null>;
  acknowledgeMonitorAlert(id: string, requestBy: string): Promise<boolean>;
};
