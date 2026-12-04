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

// Post one message per exception and retain failed deliveries for a later retry.
export async function sendMonitorNotifications(pool, {
  fetcher = fetch,
  endpoint = process.env.STANDARDS_MONITOR_WEBHOOK_URL,
  sourceIds,
} = {}) {
  const url = notificationUrl(endpoint);
  if (!url) return { status: "disabled", sent: 0, pending: 0 };
  const client = await pool.connect();
  let locked = false;
  const filter = sourceIds ?? null;
  try {
    const { rows: [lease] } = await client.query(
      "SELECT pg_try_advisory_lock(hashtext('standards-monitor:deliver-notification')) AS locked",
    );
    locked = lease.locked;
    if (!locked) return { status: "busy", sent: 0, pending: 0 };
    const pendingExpression = `
      resolved_at IS NULL AND notified_at IS NULL AND acknowledged_by IS NULL
      AND ($1::text[] IS NULL OR source_id=ANY($1::text[]))
    `;
    const { rows } = await client.query(`
      SELECT id FROM standard_monitor_alerts WHERE ${pendingExpression}
        AND (last_attempt_at IS NULL OR last_attempt_at < now()-interval '1 minute')
      ORDER BY created_at, id LIMIT 12
    `, [filter]);
    let sent = 0;
    let next = 0;
    const deliveries = await Promise.allSettled(Array.from({ length: Math.min(rows.length, 4) }, async () => {
      for (let row = rows[next++]; row; row = rows[next++]) {
        // Check again after acquiring the batch lock so an operator may acknowledge an unsent alert.
        const { rows: [item] } = await client.query(`
          UPDATE standard_monitor_alerts SET last_attempt_at=now(), attempts=attempts+1
          WHERE id=$1 AND resolved_at IS NULL AND notified_at IS NULL AND acknowledged_by IS NULL
          RETURNING source_id, code, message, created_at
        `, [row.id]);
        if (!item) continue;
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
    const { rows: [remaining] } = await client.query(`
      SELECT count(*)::int AS count FROM standard_monitor_alerts WHERE ${pendingExpression}
    `, [filter]);
    return { status: remaining.count ? "pending" : "sent", sent, pending: remaining.count };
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
