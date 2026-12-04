import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { standardMonitorChecks } from "./standards-monitor-schema";

const time = (column: string) => timestamp(column, { withTimezone: true });

export const standardWeeklyRuns = pgTable("standard_weekly_runs", {
  id: uuid().primaryKey().defaultRandom(),
  mode: text().notNull(),
  runId: text("run_id").notNull(),
  runAttempt: integer("run_attempt").notNull(),
  weekKey: date("week_key", { mode: "string" }).notNull(),
  status: text().notNull().default("collecting"),
  observationOnly: boolean("observation_only").notNull(),
  reportHash: text("report_hash").notNull(),
  retryHash: text("retry_hash"),
  startedAt: time("started_at").notNull().defaultNow(),
  finishedAt: time("finished_at"),
}, (table) => [
  unique("standard_weekly_runs_attempt").on(table.mode, table.runId, table.runAttempt),
  index("standard_weekly_runs_latest").on(table.mode, table.startedAt.desc()),
  check("standard_weekly_runs_mode", sql`${table.mode} IN ('trial', 'production')`),
  check("standard_weekly_runs_status", sql`${table.status} IN ('collecting', 'complete', 'incomplete', 'superseded')`),
  check("standard_weekly_runs_identity", sql`${table.runId} ~ '^[1-9][0-9]{0,19}$' AND ${table.runAttempt} > 0`),
]);

export const standardWeeklySources = pgTable("standard_weekly_sources", {
  weeklyRunId: uuid("weekly_run_id").notNull().references(() => standardWeeklyRuns.id),
  sourceId: text("source_id").notNull(),
  initialStatus: text("initial_status").notNull(),
  reportedStatus: text("reported_status").notNull(),
  reportedFingerprint: text("reported_fingerprint"),
  status: text().notNull(),
  serverFingerprint: text("server_fingerprint"),
  serverCheckId: uuid("server_check_id").references(() => standardMonitorChecks.id),
  outcome: text(),
  code: text(),
  retried: boolean().notNull().default(false),
  beforeRetry: jsonb("before_retry"),
  verifiedAt: time("verified_at"),
}, (table) => [
  primaryKey({ columns: [table.weeklyRunId, table.sourceId] }),
  index("standard_weekly_sources_history").on(table.sourceId, table.verifiedAt.desc())
    .where(sql`${table.status} = 'verified'`),
  check("standard_weekly_sources_initial_status", sql`${table.initialStatus} IN ('ok', 'failed', 'unreported')`),
  check("standard_weekly_sources_reported_status", sql`${table.reportedStatus} IN ('ok', 'failed', 'unreported')`),
  check("standard_weekly_sources_status", sql`${table.status} IN ('unreported', 'pending', 'verifying', 'verified', 'unchanged', 'mismatch', 'failed')`),
  check("standard_weekly_sources_reported_fingerprint", sql`(${table.reportedStatus} = 'ok') = (${table.reportedFingerprint} IS NOT NULL) AND (${table.reportedFingerprint} IS NULL OR ${table.reportedFingerprint} ~ '^[0-9a-f]{64}$')`),
  check("standard_weekly_sources_server_fingerprint", sql`${table.serverFingerprint} IS NULL OR ${table.serverFingerprint} ~ '^[0-9a-f]{64}$'`),
]);
