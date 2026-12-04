function notificationUrl(endpoint) {
  try {
    if (!endpoint) return null;
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash ? url : null;
  } catch {
    return null;
  }
}

export function isMonitorNotificationConfigured() {
  return notificationUrl(process.env.STANDARDS_MONITOR_WEBHOOK_URL) !== null;
}

function inQuietHours(timestamp) {
  const jst = new Date(timestamp + 9 * 60 * 60_000);
  return jst.getUTCHours() < 9;
}

// Post one message per exception and retain failed deliveries for a later retry.
export async function sendMonitorNotifications(pool, {
  fetcher = fetch,
  endpoint = process.env.STANDARDS_MONITOR_WEBHOOK_URL,
  sourceIds,
  now = Date.now,
} = {}) {
  const url = notificationUrl(endpoint);
  if (!url) return { status: "disabled", sent: 0, pending: 0 };
  let deferred = inQuietHours(now());
  const client = await pool.connect();
  let locked = false;
  let sent = 0;
  const filter = sourceIds ?? null;
  const pendingExpression = `
    resolved_at IS NULL AND notified_at IS NULL AND acknowledged_by IS NULL
    AND ($1::text[] IS NULL OR source_id=ANY($1::text[]))
  `;
  async function receipt() {
    const { rows: [remaining] } = await client.query(`
      SELECT count(*)::int AS count FROM standard_monitor_alerts WHERE ${pendingExpression}
    `, [filter]);
    const pending = remaining.count;
    return { status: pending ? deferred ? "deferred" : "pending" : "sent", sent, pending };
  }
  try {
    if (deferred) return await receipt();
    const { rows: [lease] } = await client.query(
      "SELECT pg_try_advisory_lock(hashtext('standards-monitor:deliver-notification')) AS locked",
    );
    locked = lease.locked;
    if (!locked) return { status: "busy", sent: 0, pending: 0 };
    const { rows } = await client.query(`
      SELECT id,last_attempt_at FROM standard_monitor_alerts WHERE ${pendingExpression}
        AND (last_attempt_at IS NULL OR last_attempt_at < now()-interval '1 minute')
      ORDER BY created_at, id LIMIT 12
    `, [filter]);
    let next = 0;
    const deliveries = await Promise.allSettled(Array.from({ length: Math.min(rows.length, 4) }, async () => {
      for (let row = rows[next++]; row; row = rows[next++]) {
        if (inQuietHours(now())) {
          deferred = true;
          return;
        }
        // Check again after acquiring the batch lock so an operator may acknowledge an unsent alert.
        const { rows: [item] } = await client.query(`
          UPDATE standard_monitor_alerts SET last_attempt_at=now(), attempts=attempts+1
          WHERE id=$1 AND resolved_at IS NULL AND notified_at IS NULL AND acknowledged_by IS NULL
          RETURNING source_id, code, message, created_at
        `, [row.id]);
        if (!item) continue;
        if (inQuietHours(now())) {
          // Midnight may pass while the claim waits on the database.
          await client.query(`
            UPDATE standard_monitor_alerts SET last_attempt_at=$2, attempts=attempts-1 WHERE id=$1
          `, [row.id, row.last_attempt_at]);
          deferred = true;
          return;
        }
        let delivered = false;
        try {
          const response = await fetcher(url, {
            method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": row.id },
            body: JSON.stringify({
              text: `標準記録監視（要確認） ${item.source_id} ${item.message || item.code}`, time: item.created_at,
            }),
            signal: AbortSignal.timeout(3_000), redirect: "error", credentials: "omit",
          });
          delivered = response.ok;
          await response.body?.cancel();
        } catch {
          // Keep the same outbox ID so a later attempt uses the same delivery key.
        }
        if (delivered) {
          await client.query("UPDATE standard_monitor_alerts SET notified_at=now() WHERE id=$1", [row.id]);
          sent++;
        }
      }
    }));
    const failed = deliveries.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return await receipt();
  } finally {
    try {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('standards-monitor:deliver-notification'))");
      client.release();
    } catch (error) {
      client.release(true);
      throw error;
    }
  }
}
