import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createWeeklyMonitorService } from "../src/lib/weekly-monitor-store.mjs";

const db = await PGlite.create();
const query = (sql, args) => db.query(sql, args);
const pg = { query, connect: async () => ({ query, release() {} }) };
const calls = [];
const returned = new Map();
const fingerprints = Object.fromEntries([..."abcdef"].map((character) => [character, character.repeat(64)]));
const good = (id, fingerprint) => ({ id, status: "ok", fingerprint: fingerprints[fingerprint] });
const bad = (id) => ({ id, status: "failed" });
const ids = ["alpha", "beta", "gamma"];
const service = createWeeklyMonitorService(pg, {
  sourceIds: ids,
  async verifySource(id, fingerprint, opts) {
    calls.push({ id, fingerprint, ...opts });
    const result = returned.get(id) ?? { status: "completed", outcome: "validated", fingerprint };
    returned.delete(id);
    return result;
  },
});
const send = (mode, runId, runAttempt, phase, sources = [], runCreatedAt = new Date().toISOString()) =>
  service.submitWeeklyReport({ runId, runAttempt, phase, sources }, mode,
    mode === "production" ? { runCreatedAt } : undefined);
const production = (phase, sources, id = "100", attempt = 1) => send("production", id, attempt, phase, sources);

try {
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const item of journal.entries) {
    await db.exec(readFileSync(new URL(`../drizzle/${item.tag}.sql`, import.meta.url), "utf8"));
  }

  await assert.rejects(() => production("report", [good("foreign", "a")]), { code: "invalid" });
  await assert.rejects(() => production("report", [good("alpha", "a"), good("alpha", "a")]), { code: "invalid" });
  await assert.rejects(() => production("finish"), { code: "conflict" });
  await assert.rejects(() => production("verify", [good("alpha", "a"), good("beta", "b")]), { code: "invalid" });

  const firstReport = [good("alpha", "a"), bad("beta"), good("gamma", "c")];
  assert.deepEqual(await production("report", firstReport), {
    mode: "production", changedSourceIds: ["alpha", "gamma"], retrySourceIds: ["beta"],
  });
  assert.equal(calls.length, 0);
  assert.equal((await service.getWeeklyHealthHistory()).lastSuccessAt, null);
  assert.equal((await service.getWeeklyHealthHistory()).latest.status, "collecting");
  assert.equal((await query("SELECT count(*)::int AS count FROM standard_weekly_sources WHERE verified_at IS NOT NULL")).rows[0].count, 0);
  await assert.rejects(() => production("verify", [good("alpha", "b")]), { code: "conflict" });
  returned.set("alpha", { status: "completed", outcome: "review", code: "review_changes", fingerprint: fingerprints.a });
  const verified = await production("verify", [good("alpha", "a")]);
  assert.equal(verified.status, "verified");
  assert.deepEqual(await production("verify", [good("alpha", "a")]), verified);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { id: "alpha", fingerprint: fingerprints.a, mode: "production", observationOnly: true });

  returned.set("gamma", { status: "completed", outcome: "review", code: "weekly_mismatch", fingerprint: fingerprints.f });
  assert.equal((await production("verify", [good("gamma", "c")])).status, "mismatch");
  assert.equal((await production("verify", [good("gamma", "c")])).status, "mismatch");
  assert.equal(calls.length, 2);
  assert.deepEqual(await production("report", [...firstReport].reverse()), {
    mode: "production", changedSourceIds: [], retrySourceIds: ["beta", "gamma"],
  });
  await assert.rejects(() => production("report", [good("alpha", "b")]), { code: "conflict" });
  await assert.rejects(() => production("retry", [good("alpha", "a")]), { code: "conflict" });
  const retries = [good("gamma", "f"), good("beta", "b")];
  const retried = await production("retry", retries);
  assert.deepEqual(retried, { mode: "production", changedSourceIds: ["beta", "gamma"], retrySourceIds: [] });
  assert.deepEqual(await production("retry", [...retries].reverse()), retried);
  await assert.rejects(() => production("retry", [bad("beta")]), { code: "conflict" });
  const priorGamma = (await query("SELECT before_retry FROM standard_weekly_sources WHERE source_id='gamma'")).rows[0];
  assert.equal(priorGamma.before_retry.status, "mismatch");
  assert.equal(priorGamma.before_retry.reportedFingerprint, fingerprints.c);
  assert.equal(priorGamma.before_retry.serverFingerprint, fingerprints.f);
  returned.set("beta", { status: "in_progress" });
  assert.equal((await production("verify", [good("beta", "b")])).status, "pending");
  assert.equal((await production("verify", [good("beta", "b")])).status, "verified");
  assert.equal((await production("verify", [good("gamma", "f")])).status, "verified");

  const complete = await production("finish");
  assert.equal(complete.status, "complete");
  assert.equal(complete.verifiedCount, ids.length);
  assert.equal(complete.failedCount, 0);
  assert.deepEqual(await production("finish"), complete);
  const firstSuccess = await service.getWeeklyHealthHistory();
  assert.equal(firstSuccess.latest.status, "complete");
  assert.equal(firstSuccess.lastSuccessWeek, complete.weekKey);
  assert.match(firstSuccess.lastSuccessAt, /^\d{4}-\d{2}-\d{2}T/);

  const reportTwo = [good("alpha", "a"), good("beta", "e")];
  assert.deepEqual(await production("report", reportTwo, "101"), {
    mode: "production", changedSourceIds: ["alpha", "beta"], retrySourceIds: ["gamma"],
  });
  assert.equal((await production("verify", [good("alpha", "a")], "101")).status, "verified");
  assert.equal(calls.length, 6, "The observe-only difference must be revisited even though its fingerprint stayed the same");
  assert.equal(calls.at(-1).id, "alpha");
  assert.equal(calls.at(-1).observationOnly, false);
  returned.set("beta", { status: "completed", outcome: "review", fingerprint: fingerprints.e, code: "mixed_versions" });
  assert.equal((await production("verify", [good("beta", "e")], "101")).status, "mismatch");
  assert.equal(calls.at(-1).observationOnly, false);
  const broken = await production("finish", [], "101");
  assert.equal(broken.status, "incomplete");
  assert.deepEqual(broken.failedSourceIds, ["beta", "gamma"]);
  assert.deepEqual(await production("finish", [], "101"), broken);
  assert.equal((await service.getWeeklyHealthHistory()).lastSuccessAt, firstSuccess.lastSuccessAt);
  assert.equal((await query("SELECT count(*)::int AS count FROM standard_monitor_alerts WHERE code='weekly_source_failed'")).rows[0].count, 2);
  await assert.rejects(() => production("retry", [good("beta", "b")], "101"), { code: "conflict" });

  const matchingReports = [good("alpha", "a"), good("beta", "b"), good("gamma", "f")];
  assert.deepEqual(await production("report", matchingReports, "101", 2), {
    mode: "production", changedSourceIds: ["beta", "gamma"], retrySourceIds: [],
  });
  await assert.rejects(() => production("report", reportTwo, "101", 1), { code: "conflict" });
  await assert.rejects(() => production("finish"), { code: "conflict" });
  assert.equal((await production("verify", [good("beta", "b")], "101", 2)).status, "verified");
  assert.equal((await production("verify", [good("gamma", "f")], "101", 2)).status, "verified");
  assert.equal((await production("finish", [], "101", 2)).unchangedCount, 1);
  assert.equal((await query("SELECT count(*)::int AS count FROM standard_monitor_alerts WHERE code='weekly_source_failed' AND resolved_at IS NULL")).rows[0].count, 0);

  assert.deepEqual(await send("trial", "500", 1, "report", matchingReports), {
    mode: "trial", changedSourceIds: ids, retrySourceIds: [],
  });
  assert.equal((await send("trial", "500", 1, "verify", [good("alpha", "a")])).status, "verified");
  assert.equal(calls.at(-1).observationOnly, true);
  const trialFinish = await send("trial", "500", 1, "finish");
  assert.equal(trialFinish.status, "incomplete");
  assert.equal((await service.getWeeklyHealthHistory()).latest.status, "complete");
  assert.equal((await query("SELECT count(*)::int AS count FROM standard_monitor_alerts WHERE code='weekly_source_failed'")).rows[0].count, 2);

  await production("report", [bad("alpha")], "200");
  await query("UPDATE standard_weekly_runs SET started_at=now()-interval '2 days' WHERE run_id='200'");
  await assert.rejects(() => production("retry", [good("alpha", "a")], "200"), { code: "conflict" });
  await production("report", matchingReports, "201");
  assert.equal((await query("SELECT status FROM standard_weekly_runs WHERE run_id='200'")).rows[0].status, "superseded");
  await assert.rejects(() => production("verify", [good("alpha", "a")], "200"), { code: "conflict" });

  const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  await assert.rejects(() => service.submitWeeklyReport({
    runId: "202", runAttempt: 1, phase: "report", sources: matchingReports,
  }, "production"), { code: "invalid" });
  await assert.rejects(
    () => send("production", "202", 1, "report", matchingReports, lastWeek),
    { code: "conflict" },
  );
  await assert.rejects(
    () => send("production", "202", 2, "report", matchingReports, lastWeek),
    { code: "conflict" },
  );
  await query("UPDATE standard_weekly_runs SET week_key=week_key-7 WHERE run_id='201'");
  await assert.rejects(() => production("report", matchingReports, "201", 2), { code: "conflict" });
  assert.equal((await query("SELECT count(*)::int AS count FROM standard_weekly_runs WHERE run_id='202' OR (run_id='201' AND run_attempt=2)")).rows[0].count, 0);

  console.log("Weekly monitor persistence passed: reports do not prove a source; matched fetch, receipt replay, scoped retry, old attempts, failure outbox, trial and first production isolation.");
} finally {
  await db.close();
}
