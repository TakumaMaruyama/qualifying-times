DROP INDEX "standard_monitor_alerts_one_open";--> statement-breakpoint
ALTER TABLE "standard_monitor_alerts" ADD COLUMN "check_id" uuid;--> statement-breakpoint
ALTER TABLE "standard_monitor_alerts" ADD COLUMN "acknowledged_by" text;--> statement-breakpoint
ALTER TABLE "standard_monitor_alerts" ADD CONSTRAINT "standard_monitor_alerts_check_id_standard_monitor_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."standard_monitor_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "standard_monitor_alerts_one_open" ON "standard_monitor_alerts" USING btree ("source_id","code","fingerprint") WHERE "standard_monitor_alerts"."resolved_at" IS NULL OR "standard_monitor_alerts"."acknowledged_by" IS NOT NULL;