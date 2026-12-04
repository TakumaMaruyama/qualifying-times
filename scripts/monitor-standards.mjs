import { Pool } from "pg";
import { monitorSourceById, monitorSources } from "../data/monitor-sources.mjs";
import { createMonitorService } from "../src/lib/monitor-runner.mjs";

const [mode, sourceId, ...rest] = process.argv.slice(2);
const report = (value) => console.log(JSON.stringify(value));
const fail = (message) => { console.error(message); process.exitCode = 1; };

async function prune(pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE standard_monitor_bodies IN SHARE ROW EXCLUSIVE MODE");
    const { rows } = await client.query(`SELECT id FROM (
      SELECT id, finished_at,
        row_number() OVER (PARTITION BY source_id,status,revision_id,COALESCE(semantic_fingerprint,fingerprint,message,'') ORDER BY finished_at,id) AS first_occurrence,
        row_number() OVER (PARTITION BY source_id,status,revision_id,COALESCE(semantic_fingerprint,fingerprint,message,'') ORDER BY finished_at DESC,id DESC) AS last_occurrence
      FROM standard_monitor_checks WHERE finished_at IS NOT NULL AND status NOT IN ('staged','published')
    ) checks WHERE finished_at < now()-interval '30 days' AND first_occurrence>1 AND last_occurrence>1
    AND NOT EXISTS (SELECT 1 FROM standard_monitor_alerts a WHERE a.check_id=checks.id)
    AND NOT EXISTS (SELECT 1 FROM standard_weekly_sources w
      WHERE w.server_check_id=checks.id OR w.before_retry->>'serverCheckId'=checks.id::text) LIMIT 20000`);
    const ids = rows.map(({ id }) => id);
    await client.query("DELETE FROM standard_monitor_observations WHERE check_id=ANY($1::uuid[])", [ids]);
    await client.query("DELETE FROM standard_monitor_checks WHERE id=ANY($1::uuid[])", [ids]);
    await client.query("DELETE FROM standard_monitor_bodies b WHERE NOT EXISTS (SELECT 1 FROM standard_monitor_observations o WHERE o.sha256=b.sha256)");
    await client.query(`DELETE FROM standard_monitor_runs WHERE finished_at < now()-interval '30 days'
      AND id NOT IN (SELECT id FROM standard_monitor_runs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1)`);
    await client.query("COMMIT");
    report({ status: "pruned", checks: ids.length });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  if (mode === "--list" && !sourceId) return report(monitorSources);
  if (rest.length || (sourceId ? mode !== "--source" || !monitorSourceById.has(sourceId) : mode !== "--prune")) {
    fail("使用法: monitor:standards [--list | --prune | --source <登録ソースID>]");
    return;
  }
  if (!process.env.DATABASE_URL) return fail("DATABASE_URL が未設定です。");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 15, connectionTimeoutMillis: 5000 });
  pool.on("error", () => fail("監視ジョブとデータベースの接続が中断しました。"));
  try {
    const monitor = createMonitorService(pool, {
      observeOnly: process.env.STANDARDS_MONITOR_OBSERVE_ONLY === "1",
    });
    if (mode === "--source") {
      const result = await monitor.enqueueMonitorCheck(sourceId, "operator-cli");
      report(result);
      if (result?.outcome === "failed") process.exitCode = 1;
    } else {
      await prune(pool);
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch {
  fail("標準記録監視を実行できませんでした。監視用DB設定と適用済みmigrationを確認してください。");
}
