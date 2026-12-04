import "server-only";

import { pool } from "@/db/client";
import { weeklyMonitorSources } from "./monitor-observation.mjs";
import { createMonitorService, monitorObservationOnlyEnabled } from "./monitor-runner.mjs";
import { createWeeklyMonitorService } from "./weekly-monitor-store.mjs";

const sourceById = new Map(weeklyMonitorSources.map((source) => [source.id, source]));
const autoEnabled = (process.env.STANDARDS_MONITOR_AUTOPUBLISH ?? "").split(",")
  .some((sourceId) => sourceId.trim() === "japan-open-2026");
const deploymentObserveOnly = monitorObservationOnlyEnabled();
const monitor = createMonitorService(pool, {
  allowedAuto: autoEnabled ? ["japan-open-2026"] : [], observeOnly: deploymentObserveOnly,
});

export const { submitWeeklyReport, getWeeklyHealthHistory } = createWeeklyMonitorService(pool, {
  sourceIds: [...sourceById.keys()],
  async verifySource(sourceId, expectedFingerprint, { mode, observationOnly }) {
    const source = sourceById.get(sourceId);
    if (!source) throw new Error("A registered weekly source was removed before verification.");
    const observeOnly = observationOnly || deploymentObserveOnly;
    const result = await monitor.checkSource(source, {
      expectedFingerprint,
      force: true,
      trial: mode === "trial",
      observeOnly,
    });
    return {
      ...result,
      recheckAfterObservation: mode === "production" && observeOnly
        && (result.outcome === "review" || result.outcome === "changed"),
    };
  },
});
