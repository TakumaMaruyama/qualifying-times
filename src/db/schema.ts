import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

export const standardLevelEnum = pgEnum("standard_level", [
  "national",
  "kyushu",
  "kagoshima",
]);

export const courseEnum = pgEnum("course", ["SCM", "LCM", "ANY"]);

export const genderEnum = pgEnum("gender", ["M", "F"]);

export const sources = pgTable("sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  url: text("url"),
  pagesJson: jsonb("pages_json"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const meets = pgTable(
  "meets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    level: standardLevelEnum("level").notNull(),
    season: integer("season").notNull(),
    course: courseEnum("course").notNull(),
    name: text("name").notNull(),
    meetDate: date("meet_date", { mode: "string" }),
    meetEndDate: date("meet_end_date", { mode: "string" }),
    metadataJson: jsonb("metadata_json"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("meets_unique_key").on(
      table.level,
      table.season,
      table.course,
      table.name,
    ),
    index("meets_lookup_idx").on(table.season, table.course, table.level),
  ],
);

export const standards = pgTable(
  "standards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetId: uuid("meet_id")
      .notNull()
      .references(() => meets.id, { onDelete: "cascade" }),
    gender: genderEnum("gender").notNull(),
    ageMin: integer("age_min").notNull(),
    ageMax: integer("age_max").notNull(),
    eventCode: text("event_code").notNull(),
    timeMs: integer("time_ms").notNull(),
    sourceId: uuid("source_id").references(() => sources.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("standards_unique_key").on(
      table.meetId,
      table.gender,
      table.ageMin,
      table.ageMax,
      table.eventCode,
    ),
    index("standards_meet_gender_idx").on(table.meetId, table.gender),
  ],
);

export const cheerClicks = pgTable(
  "cheer_clicks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userHash: text("user_hash").notNull(),
    cheerDate: date("cheer_date", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("cheer_clicks_user_date_unique").on(table.userHash, table.cheerDate),
    index("cheer_clicks_date_idx").on(table.cheerDate),
  ],
);

export const standardEditions = pgTable("standard_editions", {
  id: uuid("id").defaultRandom().primaryKey(),
  level: standardLevelEnum("level").notNull(),
  season: integer("season").notNull(),
  name: text("name").notNull(),
  venue: text("venue"),
  district: text("district"),
  identityKey: text("identity_key").notNull().unique(),
  version: integer("version").notNull().default(0),
  activeRevisionId: uuid("active_revision_id"),
  displayRevisionId: uuid("display_revision_id"),
  held: boolean("held").notNull().default(false),
  holdReason: text("hold_reason"),
  holdScopes: jsonb("hold_scopes"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("standard_editions_lookup_idx").on(table.level, table.season, table.name),
  foreignKey({
    name: "standard_editions_active_revision_fk",
    columns: [table.activeRevisionId, table.id],
    foreignColumns: [standardRevisions.id, standardRevisions.editionId],
  }),
  foreignKey({
    name: "standard_editions_display_revision_fk",
    columns: [table.displayRevisionId, table.id],
    foreignColumns: [standardRevisions.id, standardRevisions.editionId],
  }),
]);

export const standardRevisions = pgTable("standard_revisions", {
  id: uuid("id").defaultRandom().primaryKey(),
  editionId: uuid("edition_id").notNull().references((): AnyPgColumn => standardEditions.id),
  baseVersion: integer("base_version").notNull(),
  baseRevisionId: uuid("base_revision_id"),
  status: text("status").notNull(),
  origin: text("origin").notNull(),
  actor: text("actor").notNull(),
  reason: text("reason").notNull(),
  effectiveOn: date("effective_on", { mode: "string" }),
  members: jsonb("members").notNull(),
  records: jsonb("records").notNull(),
  evidence: jsonb("evidence").notNull(),
  publicEvidence: jsonb("public_evidence").notNull(),
  changes: jsonb("changes").notNull(),
  contentHash: text("content_hash"),
  sourceHashes: text("source_hashes").array().notNull().default(sql`ARRAY[]::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("standard_revisions_identity_and_edition").on(table.id, table.editionId),
  check("standard_revisions_status_check", sql`${table.status} IN ('candidate','published','withdrawn')`),
  check("standard_revisions_origin_check", sql`${table.origin} IN ('legacy','manual','monitor','bootstrap')`),
  index("standard_revisions_edition_date_idx").on(table.editionId, table.createdAt),
]);

export const standardRevisionActions = pgTable("standard_revision_actions", {
  id: uuid("id").defaultRandom().primaryKey(),
  editionId: uuid("edition_id").notNull().references(() => standardEditions.id),
  oldRevisionId: uuid("old_revision_id").references(() => standardRevisions.id),
  newRevisionId: uuid("new_revision_id").references(() => standardRevisions.id),
  targetRevisionId: uuid("target_revision_id").references(() => standardRevisions.id),
  version: integer("version").notNull(),
  action: text("action").notNull(),
  actor: text("actor").notNull(),
  reason: text("reason").notNull(),
  scopes: jsonb("scopes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("standard_revision_actions_version_idx").on(table.editionId, table.version),
]);

export const publishedMeets = pgView("published_meets", {
  id: uuid("id").notNull(),
  level: standardLevelEnum("level").notNull(),
  season: integer("season").notNull(),
  course: courseEnum("course").notNull(),
  name: text("name").notNull(),
  meetDate: date("meet_date", { mode: "string" }),
  meetEndDate: date("meet_end_date", { mode: "string" }),
  metadataJson: jsonb("metadata_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  editionId: uuid("edition_id").notNull(),
  editionVersion: integer("edition_version").notNull(),
  revisionId: uuid("revision_id").notNull(),
  held: boolean("held").notNull(),
  holdReason: text("hold_reason"),
  holdScopes: jsonb("hold_scopes"),
  evidence: jsonb("evidence").notNull(),
  venue: text("venue"),
  district: text("district"),
  effectiveOn: date("effective_on", { mode: "string" }),
  editionRound: text("edition_round"),
}).existing();

export const publishedStandards = pgView("published_standards", {
  id: uuid("id").notNull(),
  meetId: uuid("meet_id").notNull(),
  revisionId: uuid("revision_id").notNull(),
  gender: genderEnum("gender").notNull(),
  ageMin: integer("age_min").notNull(),
  ageMax: integer("age_max").notNull(),
  gradeMin: integer("grade_min"),
  gradeMax: integer("grade_max"),
  region: text("region"),
  eventCode: text("event_code").notNull(),
  timeMs: integer("time_ms"),
  sourceId: uuid("source_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
}).existing();

export type StandardLevel = (typeof standardLevelEnum.enumValues)[number];
export type Course = (typeof courseEnum.enumValues)[number];
export type Gender = (typeof genderEnum.enumValues)[number];

export * from "./standards-monitor-schema";

export * from "./standards-weekly-schema";
