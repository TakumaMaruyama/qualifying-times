CREATE TABLE "standard_weekly_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"run_id" text NOT NULL,
	"run_attempt" integer NOT NULL,
	"week_key" date NOT NULL,
	"status" text DEFAULT 'collecting' NOT NULL,
	"observation_only" boolean NOT NULL,
	"report_hash" text NOT NULL,
	"retry_hash" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "standard_weekly_runs_attempt" UNIQUE("mode","run_id","run_attempt"),
	CONSTRAINT "standard_weekly_runs_mode" CHECK ("standard_weekly_runs"."mode" IN ('trial', 'production')),
	CONSTRAINT "standard_weekly_runs_status" CHECK ("standard_weekly_runs"."status" IN ('collecting', 'complete', 'incomplete', 'superseded')),
	CONSTRAINT "standard_weekly_runs_identity" CHECK ("standard_weekly_runs"."run_id" ~ '^[1-9][0-9]{0,19}$' AND "standard_weekly_runs"."run_attempt" > 0)
);
--> statement-breakpoint
CREATE TABLE "standard_weekly_sources" (
	"weekly_run_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"initial_status" text NOT NULL,
	"reported_status" text NOT NULL,
	"reported_fingerprint" text,
	"status" text NOT NULL,
	"server_fingerprint" text,
	"server_check_id" uuid,
	"outcome" text,
	"code" text,
	"retried" boolean DEFAULT false NOT NULL,
	"before_retry" jsonb,
	"verified_at" timestamp with time zone,
	CONSTRAINT "standard_weekly_sources_weekly_run_id_source_id_pk" PRIMARY KEY("weekly_run_id","source_id"),
	CONSTRAINT "standard_weekly_sources_initial_status" CHECK ("standard_weekly_sources"."initial_status" IN ('ok', 'failed', 'unreported')),
	CONSTRAINT "standard_weekly_sources_reported_status" CHECK ("standard_weekly_sources"."reported_status" IN ('ok', 'failed', 'unreported')),
	CONSTRAINT "standard_weekly_sources_status" CHECK ("standard_weekly_sources"."status" IN ('unreported', 'pending', 'verifying', 'verified', 'unchanged', 'mismatch', 'failed')),
	CONSTRAINT "standard_weekly_sources_reported_fingerprint" CHECK (("standard_weekly_sources"."reported_status" = 'ok') = ("standard_weekly_sources"."reported_fingerprint" IS NOT NULL) AND ("standard_weekly_sources"."reported_fingerprint" IS NULL OR "standard_weekly_sources"."reported_fingerprint" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "standard_weekly_sources_server_fingerprint" CHECK ("standard_weekly_sources"."server_fingerprint" IS NULL OR "standard_weekly_sources"."server_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "standard_weekly_sources" ADD CONSTRAINT "standard_weekly_sources_weekly_run_id_standard_weekly_runs_id_fk" FOREIGN KEY ("weekly_run_id") REFERENCES "public"."standard_weekly_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_weekly_sources" ADD CONSTRAINT "standard_weekly_sources_server_check_id_standard_monitor_checks_id_fk" FOREIGN KEY ("server_check_id") REFERENCES "public"."standard_monitor_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "standard_weekly_runs_latest" ON "standard_weekly_runs" USING btree ("mode","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "standard_weekly_sources_history" ON "standard_weekly_sources" USING btree ("source_id","verified_at" DESC NULLS LAST) WHERE "standard_weekly_sources"."status" = 'verified';