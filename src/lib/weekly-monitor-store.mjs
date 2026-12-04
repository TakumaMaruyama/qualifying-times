import { createHash } from "node:crypto";
import { z } from "zod";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().min(1).max(120);
const creationTime = z.iso.datetime({ offset: true });
const reportSource = z.discriminatedUnion("status", [
  z.object({ id, status: z.literal("ok"), fingerprint: hash }).strict(),
  z.object({ id, status: z.literal("failed") }).strict(),
]);
export const weeklyReportSchema = z.object({
  runId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  runAttempt: z.number().int().min(1).max(2147483647),
  phase: z.enum(["report", "retry", "verify", "finish"]),
  sources: z.array(reportSource).max(100),
}).strict().superRefine(({ phase, sources }, ctx) => {
  if ((phase === "verify" && (sources.length !== 1 || sources[0].status !== "ok"))
    || (phase === "finish" && sources.length !== 0)
    || (phase === "retry" && sources.length === 0)) {
    ctx.addIssue({ code: "custom", path: ["sources"], message: "This phase has an invalid source list." });
  }
  if (new Set(sources.map(({ id }) => id)).size !== sources.length) {
    ctx.addIssue({ code: "custom", path: ["sources"], message: "Duplicate source." });
  }
});

const failing = new Set(["failed", "mismatch", "unreported"]);
const waiting = new Set(["pending", "verifying"]);
const successful = new Set(["verified", "unchanged"]);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const timestamp = (value) => value == null ? null : new Date(value).toISOString();
const sameAttempt = (latest, input) => latest?.run_id === input.runId && latest.run_attempt === input.runAttempt;
const latestOrder = "length(run_id) DESC, run_id DESC, run_attempt DESC";

export class WeeklyReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WeeklyReportError";
    this.code = code;
  }
}

async function transaction(client, action) {
  await client.query("BEGIN");
  try {
    const result = await action();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function latestRun(client, mode) {
  return (await client.query(`
    SELECT *, week_key::text AS week_key,
      (started_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date AS same_day
    FROM standard_weekly_runs WHERE mode=$1 ORDER BY ${latestOrder} LIMIT 1
  `, [mode])).rows[0];
}

async function currentRunWeek(client, createdAt) {
  return (await client.query(`
    SELECT date_trunc('week', now() AT TIME ZONE 'Asia/Tokyo')::date::text AS current_week,
      date_trunc('week', COALESCE($1::timestamptz, now()) AT TIME ZONE 'Asia/Tokyo')::date::text AS created_week,
      $1::timestamptz IS NULL OR $1::timestamptz <= now() + interval '30 seconds' AS not_future
  `, [createdAt ?? null])).rows[0];
}

async function sourceRows(client, runId) {
  return (await client.query("SELECT * FROM standard_weekly_sources WHERE weekly_run_id=$1 ORDER BY source_id", [runId])).rows;
}

function pendingWork(run, rows) {
  return {
    mode: run.mode,
    changedSourceIds: rows.filter(({ status }) => waiting.has(status)).map(({ source_id }) => source_id),
    retrySourceIds: rows.filter(({ status, retried }) => !retried && failing.has(status)).map(({ source_id }) => source_id),
  };
}

function completedResponse(run, rows) {
  return {
    mode: run.mode, status: run.status, weekKey: run.week_key,
    sourceCount: rows.length,
    verifiedCount: rows.filter(({ status }) => status === "verified").length,
    unchangedCount: rows.filter(({ status }) => status === "unchanged").length,
    failedCount: rows.filter(({ status }) => !successful.has(status)).length,
    failedSourceIds: rows.filter(({ status }) => !successful.has(status)).map(({ source_id }) => source_id),
  };
}

function classifyVerification(result, fingerprint) {
  if (result.status === "in_progress" || result.status === "queued") return "pending";
  if (result.code === "weekly_mismatch" || result.code === "mixed_versions"
    || (result.fingerprint && result.fingerprint !== fingerprint)) return "mismatch";
  if (result.status !== "completed" || result.outcome === "failed" || result.code === "update_conflict"
    || result.fingerprint !== fingerprint) return "failed";
  return "verified";
}

function verifyResponse(mode, row) {
  return {
    mode, sourceId: row.source_id, status: row.status === "unchanged" ? "verified" : row.status,
    outcome: row.outcome ?? null, code: row.code ?? null,
  };
}

async function verifiedBaseline(client, mode, ids) {
  return (await client.query(`
    SELECT source_id, COALESCE(server_fingerprint, reported_fingerprint) AS server_fingerprint FROM (
      SELECT DISTINCT ON (s.source_id) s.source_id,s.server_fingerprint,s.reported_fingerprint,s.status,
        s.outcome,r.observation_only
      FROM standard_weekly_sources s JOIN standard_weekly_runs r ON r.id=s.weekly_run_id
      WHERE r.mode=$1 AND s.source_id=ANY($2)
      ORDER BY s.source_id, length(r.run_id) DESC, r.run_id DESC, r.run_attempt DESC
    ) latest WHERE status IN ('verified','unchanged')
      AND COALESCE(outcome, '') <> 'observation_review'
      AND NOT (observation_only AND COALESCE(outcome, '') IN ('review', 'changed'))
  `, [mode, ids])).rows;
}

function responseRows(sources, rows, baseline) {
  const inputs = new Map(sources.map((row) => [row.id, row]));
  const verified = new Map(baseline.map(({ source_id, server_fingerprint }) => [source_id, server_fingerprint]));
  return rows.map((sourceId) => {
    const item = inputs.get(sourceId);
    const unchanged = item?.status === "ok" && verified.get(sourceId) === item.fingerprint;
    return {
      source_id: sourceId,
      reported_status: item?.status ?? "unreported",
      reported_fingerprint: item?.fingerprint ?? null,
      status: !item ? "unreported" : item.status === "failed" ? "failed" : unchanged ? "unchanged" : "pending",
    };
  });
}

const responseRecordset = `jsonb_to_recordset($2::jsonb) AS item(
  source_id text, reported_status text, reported_fingerprint text, status text
)`;

async function queueFailureAlerts(client, run, rows) {
  if (run.mode !== "production") return;
  for (const row of rows) {
    if (successful.has(row.status)) continue;
    await client.query(`
      INSERT INTO standard_monitor_alerts (source_id, code, fingerprint, message, check_id)
      VALUES ($1,'weekly_source_failed',$2,$3,$4)
      ON CONFLICT (source_id,code,fingerprint) WHERE resolved_at IS NULL OR acknowledged_by IS NOT NULL DO NOTHING
    `, [row.source_id, digest([run.week_key, row.source_id, row.status]), row.status === "mismatch"
      ? "週次監視の取得結果と公式資料の再取得結果が一致しません。原本の確認が必要です。"
      : "週次監視で公式資料の確認を完了できませんでした。取得状況と原本を確認してください。",
    row.server_check_id]);
  }
  const recovered = rows.filter(({ status }) => successful.has(status)).map(({ source_id }) => source_id);
  if (recovered.length) await client.query(`
    UPDATE standard_monitor_alerts SET resolved_at=now()
    WHERE source_id=ANY($1) AND code='weekly_source_failed' AND resolved_at IS NULL
  `, [recovered]);
}

export function createWeeklyMonitorService(pool, { sourceIds, verifySource }) {
  const registry = new Set(sourceIds);
  if (!registry.size || registry.size > 100 || registry.size !== sourceIds.length) {
    throw new Error("The weekly source registry must have 1 to 100 distinct sources.");
  }

  async function report(client, mode, latest, input, weekKey) {
    const receivedHash = digest(input.sources.toSorted((a, b) => a.id.localeCompare(b.id)));
    if (sameAttempt(latest, input)) {
      if (latest.report_hash !== receivedHash) throw new WeeklyReportError("conflict", "A different report already exists.");
      return latest.status === "collecting"
        ? pendingWork(latest, await sourceRows(client, latest.id))
        : pendingWork(latest, []);
    }

    const { rows: [successfulRun] } = await client.query(`
      SELECT id FROM standard_weekly_runs WHERE mode='production' AND status='complete'
      ORDER BY ${latestOrder} LIMIT 1
    `);
    const observationOnly = mode === "trial" || !successfulRun
      || (latest?.run_id === input.runId && latest.observation_only);
    return transaction(client, async () => {
      if (latest?.status === "collecting") {
        await client.query("UPDATE standard_weekly_runs SET status='superseded', finished_at=now() WHERE id=$1", [latest.id]);
        await queueFailureAlerts(client, latest, await sourceRows(client, latest.id));
      }
      const { rows: [run] } = await client.query(`
        INSERT INTO standard_weekly_runs (mode,run_id,run_attempt,week_key,report_hash,observation_only)
        VALUES ($1,$2,$3,$4::date,$5,$6) RETURNING *
      `, [mode, input.runId, input.runAttempt, weekKey, receivedHash, observationOnly]);
      const ids = [...registry];
      const prior = await verifiedBaseline(client, mode, ids);
      const rows = responseRows(input.sources, ids, prior);
      await client.query(`
        INSERT INTO standard_weekly_sources (weekly_run_id,source_id,initial_status,reported_status,reported_fingerprint,status)
        SELECT $1,source_id,reported_status,reported_status,reported_fingerprint,status FROM ${responseRecordset}
      `, [run.id, JSON.stringify(rows)]);
      return pendingWork(run, rows);
    });
  }

  async function retry(client, run, input) {
    const retryHash = digest(input.sources.toSorted((a, b) => a.id.localeCompare(b.id)));
    const rows = await sourceRows(client, run.id);
    if (run.retry_hash === retryHash) return pendingWork(run, run.status === "collecting" ? rows : []);
    if (run.status !== "collecting" || !run.same_day || run.retry_hash) {
      throw new WeeklyReportError("conflict", "The same-day retry is already used or closed.");
    }
    const sourceById = new Map(rows.map((row) => [row.source_id, row]));
    const ids = input.sources.map(({ id }) => id);
    if (ids.some((id) => !failing.has(sourceById.get(id)?.status))) {
      throw new WeeklyReportError("conflict", "Only unresolved source failures may be retried.");
    }
    const prior = await verifiedBaseline(client, run.mode, ids);
    const result = responseRows(input.sources, ids, prior);
    return transaction(client, async () => {
      await client.query("UPDATE standard_weekly_runs SET retry_hash=$2 WHERE id=$1", [run.id, retryHash]);
      await client.query(`
        UPDATE standard_weekly_sources s SET retried=true, before_retry=jsonb_build_object(
          'status', s.status, 'reportedFingerprint', s.reported_fingerprint,
          'serverFingerprint', s.server_fingerprint, 'serverCheckId', s.server_check_id,
          'outcome', s.outcome, 'code', s.code
        ),
          reported_status=item.reported_status, reported_fingerprint=item.reported_fingerprint,
          status=item.status, server_fingerprint=NULL, server_check_id=NULL, outcome=NULL, code=NULL
        FROM ${responseRecordset} WHERE s.weekly_run_id=$1 AND s.source_id=item.source_id
      `, [run.id, JSON.stringify(result)]);
      return pendingWork(run, await sourceRows(client, run.id));
    });
  }

  async function verify(client, run, source) {
    const { rows: [row] } = await client.query(`
      SELECT * FROM standard_weekly_sources WHERE weekly_run_id=$1 AND source_id=$2
    `, [run.id, source.id]);
    if (!row || row.reported_fingerprint !== source.fingerprint) {
      throw new WeeklyReportError("conflict", "The fingerprint was not received for this attempt.");
    }
    if (!waiting.has(row.status)) return verifyResponse(run.mode, row);
    if (run.status !== "collecting") throw new WeeklyReportError("conflict", "The attempt is closed.");
    await client.query("UPDATE standard_weekly_sources SET status='verifying' WHERE weekly_run_id=$1 AND source_id=$2",
      [run.id, source.id]);
    let result;
    try {
      result = await verifySource(source.id, source.fingerprint, {
        mode: run.mode, observationOnly: run.observation_only,
      });
    } catch (error) {
      console.error("Weekly official source verification failed", error);
      result = { status: "completed", outcome: "failed", code: "verification_failed" };
    }
    const status = classifyVerification(result, source.fingerprint);
    const resultHash = hash.safeParse(result.fingerprint);
    const { rows: [updated] } = await client.query(`
      UPDATE standard_weekly_sources SET status=$3, server_fingerprint=$4, server_check_id=$5, outcome=$6,
        code=$7, verified_at=CASE WHEN $3='verified' THEN now() ELSE NULL END
      WHERE weekly_run_id=$1 AND source_id=$2 AND status='verifying' AND reported_fingerprint=$8
      RETURNING *
    `, [run.id, source.id, status, resultHash.success ? resultHash.data : null, result.checkId ?? null,
      result.recheckAfterObservation ? "observation_review" : result.outcome ?? null, result.code ?? null, source.fingerprint]);
    if (!updated) throw new WeeklyReportError("conflict", "The verification attempt was replaced.");
    return verifyResponse(run.mode, updated);
  }

  async function finish(client, run) {
    const rows = await sourceRows(client, run.id);
    if (run.status !== "collecting") return completedResponse(run, rows);
    return transaction(client, async () => {
      const status = rows.every(({ status }) => successful.has(status)) ? "complete" : "incomplete";
      await client.query("UPDATE standard_weekly_runs SET status=$2, finished_at=now() WHERE id=$1", [run.id, status]);
      await queueFailureAlerts(client, run, rows);
      return completedResponse({ ...run, status }, rows);
    });
  }

  async function submitWeeklyReport(value, mode, authority) {
    const parsed = weeklyReportSchema.safeParse(value);
    if (!parsed.success || !["trial", "production"].includes(mode)) {
      throw new WeeklyReportError("invalid", "Invalid weekly report.");
    }
    // The first creation time belongs to the authenticated transport; it is never in a report body.
    const attested = authority?.runCreatedAt !== undefined ? creationTime.safeParse(authority.runCreatedAt) : null;
    if (attested?.success === false || (mode === "production" && !attested?.success)) {
      throw new WeeklyReportError("invalid", "The original run creation time could not be verified.");
    }
    const input = parsed.data;
    if (input.sources.some(({ id }) => !registry.has(id))) throw new WeeklyReportError("invalid", "Unknown source.");
    const client = await pool.connect();
    const lock = `standards-weekly:${mode}`;
    let acquired = false;
    try {
      acquired = (await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [lock])).rows[0].locked;
      if (!acquired) {
        if (input.phase === "verify") return { mode, sourceId: input.sources[0].id, status: "pending" };
        throw new WeeklyReportError("busy", "Another weekly request is processing.");
      }
      const latest = await latestRun(client, mode);
      const period = await currentRunWeek(client, attested?.data);
      if (!period.not_future || period.created_week !== period.current_week
        || (latest?.run_id === input.runId && latest.week_key !== period.created_week)) {
        throw new WeeklyReportError("conflict", "This run belongs to another weekly monitoring period.");
      }
      if (latest && !sameAttempt(latest, input) && (BigInt(latest.run_id) > BigInt(input.runId)
        || (latest.run_id === input.runId && latest.run_attempt > input.runAttempt))) {
        throw new WeeklyReportError("conflict", "A newer run or attempt is already registered.");
      }
      if (input.phase === "report") return await report(client, mode, latest, input, period.created_week);
      if (!sameAttempt(latest, input)) throw new WeeklyReportError("conflict", "Report this attempt first.");
      if (input.phase === "retry") return await retry(client, latest, input);
      if (input.phase === "verify") return await verify(client, latest, input.sources[0]);
      return await finish(client, latest);
    } finally {
      try {
        if (acquired) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lock]);
        client.release();
      } catch (error) {
        client.release(true);
        throw error;
      }
    }
  }

  async function getWeeklyHealthHistory() {
    const [latest, completion] = await Promise.all([
      latestRun(pool, "production"),
      pool.query(`SELECT finished_at, week_key::text FROM standard_weekly_runs
        WHERE mode='production' AND status='complete' ORDER BY ${latestOrder} LIMIT 1`),
    ]);
    const success = completion.rows[0];
    return {
      latest: latest ? { weekKey: latest.week_key, status: latest.status,
        startedAt: timestamp(latest.started_at), finishedAt: timestamp(latest.finished_at) } : null,
      lastSuccessAt: timestamp(success?.finished_at), lastSuccessWeek: success?.week_key ?? null,
    };
  }

  return { submitWeeklyReport, getWeeklyHealthHistory };
}
