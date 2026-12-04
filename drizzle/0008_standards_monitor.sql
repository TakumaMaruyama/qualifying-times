CREATE TABLE "standard_monitor_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" text NOT NULL,
	"code" text NOT NULL,
	"fingerprint" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "standard_monitor_bodies" (
	"sha256" text PRIMARY KEY NOT NULL,
	"body" "bytea" NOT NULL,
	CONSTRAINT "standard_monitor_bodies_sha256" CHECK ("standard_monitor_bodies"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "standard_monitor_bodies_size" CHECK (octet_length("standard_monitor_bodies"."body") BETWEEN 1 AND 8388608)
);
--> statement-breakpoint
CREATE TABLE "standard_monitor_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'queued' NOT NULL,
	"message" text,
	"fingerprint" text,
	"semantic_fingerprint" text,
	"edition_id" uuid,
	"revision_id" uuid,
	"successful_fetch" boolean DEFAULT false NOT NULL,
	CONSTRAINT "standard_monitor_checks_status" CHECK ("standard_monitor_checks"."status" IN ('queued', 'running', 'manual', 'unchanged', 'baseline', 'changed', 'review', 'validated', 'staged', 'published', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "standard_monitor_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"check_id" uuid NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"sha256" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"media_type" text NOT NULL,
	"etag" text,
	"last_modified" text,
	"revalidated" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "standard_monitor_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"success" boolean
);
--> statement-breakpoint
ALTER TABLE "standard_monitor_observations" ADD CONSTRAINT "standard_monitor_observations_check_id_standard_monitor_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."standard_monitor_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_monitor_observations" ADD CONSTRAINT "standard_monitor_observations_sha256_standard_monitor_bodies_sha256_fk" FOREIGN KEY ("sha256") REFERENCES "public"."standard_monitor_bodies"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "standard_monitor_alerts_one_open" ON "standard_monitor_alerts" USING btree ("source_id","code","fingerprint") WHERE "standard_monitor_alerts"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "standard_monitor_alerts_latest" ON "standard_monitor_alerts" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "standard_monitor_checks_one_pending" ON "standard_monitor_checks" USING btree ("source_id") WHERE "standard_monitor_checks"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "standard_monitor_checks_history" ON "standard_monitor_checks" USING btree ("source_id","finished_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "standard_monitor_observations_check" ON "standard_monitor_observations" USING btree ("check_id");--> statement-breakpoint
CREATE INDEX "standard_monitor_observations_cache" ON "standard_monitor_observations" USING btree ("url","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "standard_monitor_runs_latest" ON "standard_monitor_runs" USING btree ("started_at" DESC NULLS LAST);