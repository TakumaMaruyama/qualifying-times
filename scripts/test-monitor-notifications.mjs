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
  const options = { endpoint: "https://webhook.invalid/receive", fetcher };

  assert.deepEqual(await sendMonitorNotifications(pool, { ...options, endpoint: "http://webhook.invalid" }), {
    status: "disabled", sent: 0, pending: 0,
  });
  assert.deepEqual(sent, []);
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
  console.log("Notification outbox passed: guard, exception-only delivery, acknowledgement, backoff and failed-only retry.");
} finally {
  await db.close();
}
