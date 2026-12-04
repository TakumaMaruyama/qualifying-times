import "server-only";

import { db } from "@/db/client";
import { createMonitorService } from "./monitor-runner.mjs";

const monitor = createMonitorService(db.$client, {
  observeOnly: process.env.STANDARDS_MONITOR_OBSERVE_ONLY === "1",
});

export const { enqueueMonitorCheck, getMonitorAdminStatus, getMonitorArtifact, acknowledgeMonitorAlert } = monitor;
