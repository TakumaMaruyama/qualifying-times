import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { sendMonitorNotifications } from "../src/lib/monitor-notifications.mjs";

const db = await PGlite.create();
const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
const pool = { async connect() { return { query: db.query.bind(db), release() {} }; } };
try {
  for (const { tag } of journal.entries) {
    await db.exec(readFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8"));
  }
  const records = await db.query(`
    INSERT INTO standard_monitor_alerts (source_id,code,fingerprint,message,acknowledged_by,resolved_at)
      VALUES ('detect-success','changed','fixture-1','新しい資料',NULL,NULL),
        ('detect-retry','failed','fixture-2','取得に失敗',NULL,NULL),
        ('detect-confirmed','changed','fixture-3','確認済み','admin',now())
      RETURNING id, source_id
  `);
  const ids = Object.fromEntries(records.rows.map(({ id, source_id }) => [source_id, id]));
  const sent = [];
  let healthy = false;
  const fetcher = async (url, options) => {
    assert.equal(url.origin, "https://webhook.invalid");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    const id = options.headers["Idempotency-Key"];
    sent.push(id);
    assert.match(JSON.parse(options.body).text, /要確認/);
    return new Response(null, { status: id === ids["detect-retry"] && !healthy ? 503 : 204 });
  };
  let time = Date.parse("2026-12-06T15:00:00.000Z");
  const options = { endpoint: "https://webhook.invalid/receive", fetcher, now: () => time };

  assert.deepEqual(await sendMonitorNotifications(pool, { ...options, endpoint: "http://webhook.invalid" }), {
    status: "disabled", sent: 0, pending: 0,
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "deferred", sent: 0, pending: 2 });
  time = Date.parse("2026-12-06T23:59:59.999Z");
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "deferred", sent: 0, pending: 2 });
  assert.deepEqual(sent, []);
  const { rows: [untouched] } = await db.query(`
    SELECT count(*)::int AS count FROM standard_monitor_alerts
      WHERE attempts > 0 OR last_attempt_at IS NOT NULL OR notified_at IS NOT NULL
  `);
  assert.equal(untouched.count, 0, "Quiet hours leave the outbox untouched");
  time = Date.parse("2026-12-07T00:00:00.000Z");
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "pending", sent: 1, pending: 1 });
  assert.deepEqual(new Set(sent), new Set([ids["detect-success"], ids["detect-retry"]]));
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "pending", sent: 0, pending: 1 });
  assert.equal(sent.length, 2, "Backoff prevents immediate failed-alert retries");
  await db.query("UPDATE standard_monitor_alerts SET last_attempt_at=now()-interval '2 minutes' WHERE id=$1", [ids["detect-retry"]]);
  healthy = true;
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "sent", sent: 1, pending: 0 });
  assert.equal(sent.at(-1), ids["detect-retry"], "The failed alert keeps its delivery identity on retry");
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "sent", sent: 0, pending: 0 });
  assert.equal(sent.length, 3, "Successful and acknowledged alerts are not sent again");

  const { rows: [midnightAlert] } = await db.query(`
    INSERT INTO standard_monitor_alerts (source_id,code,fingerprint,message)
      VALUES ('detect-midnight','changed','fixture-4','夜間の変更') RETURNING id
  `);
  const crossingPool = { async connect() {
    return {
      async query(sql, values) {
        const result = await db.query(sql, values);
        if (sql.includes("SET last_attempt_at=now()")) time = Date.parse("2026-12-07T15:00:00.000Z");
        return result;
      },
      release() {},
    };
  } };
  time = Date.parse("2026-12-07T14:59:59.999Z");
  assert.deepEqual(await sendMonitorNotifications(crossingPool, options), { status: "deferred", sent: 0, pending: 1 });
  assert.equal(sent.length, 3, "A claim that crosses midnight has not sent a webhook");
  const { rows: [unattempted] } = await db.query(
    "SELECT attempts,last_attempt_at,notified_at FROM standard_monitor_alerts WHERE id=$1", [midnightAlert.id],
  );
  assert.deepEqual(unattempted, { attempts: 0, last_attempt_at: null, notified_at: null });
  time = Date.parse("2026-12-08T00:00:00.000Z");
  assert.deepEqual(await sendMonitorNotifications(pool, options), { status: "sent", sent: 1, pending: 0 });
  assert.equal(sent.at(-1), midnightAlert.id);
  console.log("Notification outbox passed: 00:00–08:59 JST deferral, midnight race, acknowledgement, backoff and failed-only retry.");
} finally {
  await db.close();
}
