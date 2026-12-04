import "server-only";

import { db } from "@/db/client";
import { createMonitorService } from "./monitor-runner.mjs";

const monitor = createMonitorService(db.$client);

export const { enqueueMonitorCheck, getMonitorAdminStatus, getMonitorArtifact, acknowledgeMonitorAlert } = monitor;
