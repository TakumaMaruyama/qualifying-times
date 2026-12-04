import { sql } from "drizzle-orm";
import { boolean, check, customType, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const time = (column: string) => timestamp(column, { withTimezone: true });

export const standardMonitorRuns = pgTable("standard_monitor_runs", {
  id: uuid().primaryKey().defaultRandom(),
  startedAt: time("started_at").defaultNow().notNull(),
  finishedAt: time("finished_at"),
  success: boolean(),
}, (table) => [index("standard_monitor_runs_latest").on(table.startedAt.desc())]);

export const standardMonitorChecks = pgTable("standard_monitor_checks", {
  id: uuid().primaryKey().defaultRandom(),
  sourceId: text("source_id").notNull(),
  requestedBy: text("requested_by").notNull(),
  createdAt: time("created_at").defaultNow().notNull(),
  startedAt: time("started_at"),
  finishedAt: time("finished_at"),
  status: text().default("queued").notNull(),
  message: text(),
  fingerprint: text(),
  semanticFingerprint: text("semantic_fingerprint"),
  editionId: uuid("edition_id"),
  revisionId: uuid("revision_id"),
  successfulFetch: boolean("successful_fetch").default(false).notNull(),
}, (table) => [
  uniqueIndex("standard_monitor_checks_one_pending").on(table.sourceId).where(sql`${table.finishedAt} IS NULL`),
  index("standard_monitor_checks_history").on(table.sourceId, table.finishedAt.desc()),
  index("standard_monitor_checks_edition_success").on(table.editionId, table.sourceId, table.finishedAt.desc())
    .where(sql`${table.successfulFetch} AND ${table.editionId} IS NOT NULL`),
  check("standard_monitor_checks_status", sql`${table.status} IN ('queued', 'running', 'manual', 'unchanged', 'baseline', 'changed', 'review', 'validated', 'staged', 'published', 'failed')`),
]);

export const standardMonitorBodies = pgTable("standard_monitor_bodies", {
  sha256: text().primaryKey(),
  body: bytea().notNull(),
}, (table) => [
  check("standard_monitor_bodies_sha256", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
  check("standard_monitor_bodies_size", sql`octet_length(${table.body}) BETWEEN 1 AND 8388608`),
]);

export const standardMonitorObservations = pgTable("standard_monitor_observations", {
  id: uuid().primaryKey().defaultRandom(),
  checkId: uuid("check_id").notNull().references(() => standardMonitorChecks.id),
  title: text().notNull(),
  url: text().notNull(),
  sha256: text().notNull().references(() => standardMonitorBodies.sha256),
  observedAt: time("observed_at").notNull(),
  mediaType: text("media_type").notNull(),
  etag: text(),
  lastModified: text("last_modified"),
  revalidated: boolean().notNull(),
}, (table) => [
  index("standard_monitor_observations_check").on(table.checkId),
  index("standard_monitor_observations_cache").on(table.url, table.observedAt.desc()),
]);

export const standardMonitorAlerts = pgTable("standard_monitor_alerts", {
  id: uuid().primaryKey().defaultRandom(),
  checkId: uuid("check_id").references(() => standardMonitorChecks.id),
  sourceId: text("source_id").notNull(),
  code: text().notNull(),
  fingerprint: text().notNull(),
  message: text().notNull(),
  createdAt: time("created_at").defaultNow().notNull(),
  resolvedAt: time("resolved_at"),
  acknowledgedBy: text("acknowledged_by"),
  notifiedAt: time("notified_at"),
  lastAttemptAt: time("last_attempt_at"),
  attempts: integer().default(0).notNull(),
}, (table) => [
  uniqueIndex("standard_monitor_alerts_one_open").on(table.sourceId, table.code, table.fingerprint)
    .where(sql`${table.resolvedAt} IS NULL OR ${table.acknowledgedBy} IS NOT NULL`),
  index("standard_monitor_alerts_latest").on(table.createdAt.desc()),
]);
