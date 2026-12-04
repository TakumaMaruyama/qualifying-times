import { monitorSourceById, monitorSources } from "../../data/monitor-sources.mjs";
import { createStandardRevisionService } from "./standard-revision-store.mjs";
import { canonicalUrl, fetchOfficialAsset } from "./monitor-fetch.mjs";
import { collectMonitorObservation } from "./monitor-observation.mjs";
import { digest, extractStandardHtml, identifiesStandardEdition, MonitorBlock } from "./monitor-parse.mjs";
import { verifyJapanOpenPdf } from "./monitor-pdf.mjs";

const dateString = (value) => value ? new Date(value).toISOString() : null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actor = "standards-monitor";
const transient = ["fetch_failed", "file_size", "invalid_revalidation", "redirect"];
const reasons = {
  fetch_failed: "公式資料の取得に失敗しました。前回の公開値を保持します。",
  redirect: "公式資料の転送先を確認してください。",
  invalid_revalidation: "公式サーバーから検証できない応答がありました。",
  file_size: "公式資料のファイルが空か、取得上限を超えています。",
  insecure_url: "HTTPSで取得できる公式資料の登録が必要です。",
  encoding: "公式HTMLの文字コードを確認してください。",
  unsupported_format: "取得した原本は未検証の形式です。標準記録は原本を目視で確認してください。",
  image_or_embed: "表に画像や埋め込みが含まれます。原本を確認してください。",
  time_format: "時刻の区切りまたは桁数に要確認の表記があります。",
  time_bounds: "競技距離に対して要確認の記録があります。",
  coverage: "確認済み様式と標準記録の件数が一致しません。",
  layout: "確認済みの標準記録表と構造が一致しません。",
  course_layout: "男女・短水路／長水路の列構成を確認してください。",
  event: "種目名または種目の重複を確認してください。",
  age: "年齢・資格区分の表記または重複を確認してください。",
  extractor_mismatch: "2経路の読取り結果が一致しません。",
  edition_mismatch: "大会の年度・開催回の特定結果が一致しません。",
  notice: "注記・告知・資料リンクに確認が必要です。",
  mixed_versions: "再取得の間に資料が変わりました。版の混在を避けるため確認待ちです。",
  weekly_mismatch: "週次巡回後に公式資料が変わったため、再取得を待ちます。",
  attachment_limit: "関連する公式添付の件数が巡回の上限を超えました。",
  paper_unavailable: "公式要項PDFの照合を実行できませんでした。",
  paper_disagrees: "公式標準記録HTMLと公式要項PDFの数値または参加条件が一致しません。",
  edition_not_mapped: "取得した公式資料と版管理の大会を結び付けてください。",
  review_changes: "資格条件、追加・削除、または変更幅を確認してください。",
  changed: "公式サイトで前回と異なる資料または告知を取得しました。",
  update_conflict: "公開版が監視中に変わったか、自動公開が保留されています。",
};

function resultFor(status, code, extra = {}) {
  const result = { status, code, message: reasons[code], ...extra };
  if (code === "weekly_mismatch" || code === "mixed_versions") result.successfulFetch = false;
  return result;
}
const supportedMedia = (value) => /^(text\/html|application\/pdf)(;|$)/i.test(value);
const shape = (row) => [row.course, row.region ?? null, row.gender, row.ageMin, row.ageMax, row.gradeMin ?? null, row.gradeMax ?? null, row.eventCode];
const keys = (rows) => rows.map((row) => JSON.stringify(shape(row))).sort().join("\n");
const scopeOnly = ({ course, region, gender, ageMin, ageMax, gradeMin, gradeMax, eventCode }) =>
  ({ course, region, gender, ageMin, ageMax, gradeMin, gradeMax, eventCode });

async function cacheFor(client, url) {
  const cached = (await client.query(`
    SELECT o.url, o.sha256, o.media_type AS "mediaType", o.etag, o.last_modified AS "lastModified", b.body,
           (SELECT max(f.observed_at) FROM standard_monitor_observations f WHERE f.url=$1 AND NOT f.revalidated) AS "lastFullAt"
    FROM standard_monitor_observations o INNER JOIN standard_monitor_bodies b USING (sha256)
    WHERE o.url=$1 ORDER BY o.observed_at DESC LIMIT 1`, [url])).rows[0];
  return cached ? { ...cached, finalUrl: cached.url } : null;
}

async function saveObservation(client, checkId, asset) {
  await client.query(`WITH saved AS (
    INSERT INTO standard_monitor_bodies (sha256,body) VALUES ($4,$10) ON CONFLICT DO NOTHING
  ) INSERT INTO standard_monitor_observations
    (check_id,title,url,sha256,observed_at,media_type,etag,last_modified,revalidated) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [checkId, asset.title, asset.url, asset.sha256, asset.observedAt, asset.mediaType, asset.etag, asset.lastModified, asset.revalidated, asset.body]);
}

function collect(client, checkId, source, fetcher, force, assets, deadline) {
  return collectMonitorObservation({
    source,
    fetchAsset: async (url) => fetchOfficialAsset(url, { fetcher, force, deadline, cached: force ? null : await cacheFor(client, url) }),
    observe: async (asset) => {
      assets.push(asset);
      await saveObservation(client, checkId, asset);
    },
  });
}

async function holdForReview(revisions, edition, code, changedRows) {
  if (!edition?.displayRevisionId) return edition;
  if (edition.held && !edition.holdScopes?.length) return edition;
  const scopes = changedRows?.map(scopeOnly) ?? null;
  const union = scopes && new Map([...(edition.holdScopes ?? []), ...scopes].map((scope) => [JSON.stringify(shape(scope)), scope]));
  const holdScopes = union ? [...union.values()] : null;
  if (edition.held && holdScopes && holdScopes.length === edition.holdScopes.length) return edition;
  const reason = edition.held && edition.holdReason
    ? edition.holdReason
    : reasons[code];
  return revisions.holdStandardEdition({ editionId: edition.id, expectedVersion: edition.version, actor, reason, held: true, holdScopes });
}

async function analyze({ client, checkId, source, fetcher, force, assets, revisions, auto, observeOnly, verifyPdf, expectedFingerprint }) {
  if (source.manualOnly) return resultFor("manual", "insecure_url", { fingerprint: "manual" });
  const deadline = expectedFingerprint ? AbortSignal.timeout(32_000) : undefined;
  const observed = await collect(client, checkId, source, fetcher, force, assets, deadline);
  const { fingerprint, watchFingerprint } = observed;
  const meta = { fingerprint, watchFingerprint, successfulFetch: true };
  if (expectedFingerprint && expectedFingerprint !== watchFingerprint) return resultFor("review", "weekly_mismatch", meta);
  if (!supportedMedia(observed.main.mediaType)) return resultFor("review", "unsupported_format", meta);
  if (!source.profile || source.notificationOnly) {
    const previous = (await client.query(`SELECT id,semantic_fingerprint FROM standard_monitor_checks
      WHERE source_id=$1 AND successful_fetch AND semantic_fingerprint IS NOT NULL AND finished_at IS NOT NULL
      ORDER BY finished_at DESC LIMIT 1`, [source.id])).rows[0];
    const watched = { ...meta, semanticFingerprint: observed.watchFingerprint, alertFingerprint: observed.watchFingerprint };
    const candidate = source.edition && !source.notificationOnly ? await revisions.findStandardEdition(source.edition) : null;
    const registered = (source.editionEvidenceUrls ?? []).map(canonicalUrl);
    const current = candidate?.activeRevisionId && registered.length
      ? await revisions.getStandardRevision(candidate.id, candidate.activeRevisionId) : null;
    const edition = current?.evidence.some(({ url }) => url?.startsWith("https:") && registered.includes(canonicalUrl(url))) ? candidate : null;
    if (edition) watched.editionId = edition.id;
    const previousDocuments = previous && edition ? (await client.query(`SELECT DISTINCT ON (url) url,sha256
      FROM standard_monitor_observations WHERE check_id=$1 ORDER BY url, observed_at DESC`, [previous.id])).rows : [];
    const silentReplacement = previousDocuments.some(({ url, sha256 }) => registered.includes(url)
      && assets.some((asset) => asset.url === url && asset.sha256 !== sha256 && asset.mediaType === "application/pdf"));
    if (edition && previous?.semantic_fingerprint && previous.semantic_fingerprint !== observed.watchFingerprint
      && (silentReplacement || observed.corrections.length)) {
      const stable = await collect(client, checkId, source, fetcher, true, [], deadline);
      if (stable.watchFingerprint !== observed.watchFingerprint) return resultFor("review", "mixed_versions", watched);
      // Keep the evidence and alert without advancing the comparison baseline before the hold can be applied.
      if (observeOnly) return resultFor("review", "notice", { ...watched, semanticFingerprint: null });
      await holdForReview(revisions, edition, "notice");
      return resultFor("review", "notice", watched);
    }
    if (source.mode === "shadow" && !source.notificationOnly) return resultFor("review", "unsupported_format", watched);
    if (previous?.semantic_fingerprint === observed.watchFingerprint) return { status: "unchanged", ...watched };
    if (observed.alert) return resultFor("review", observed.alert, watched);
    return previous ? resultFor("changed", "changed", watched) : { status: "baseline", ...watched };
  }
  if (observed.html === null || observed.main.finalUrl !== observed.main.url) return resultFor("review", "unsupported_format", meta);
  const mappedEdition = async () => identifiesStandardEdition(observed.html, source.profile)
    ? revisions.findStandardEdition(source.edition)
    : null;
  async function holdConfirmed(code, edition, scopes) {
    if (observeOnly || !edition?.displayRevisionId || code === "edition_mismatch") return code;
    const current = await collect(client, checkId, source, fetcher, true, [], deadline);
    if (current.fingerprint !== fingerprint) return "mixed_versions";
    await holdForReview(revisions, edition, code, scopes);
    return code;
  }
  let extracted;
  try {
    extracted = extractStandardHtml(observed.html, source.profile);
  } catch (error) {
    if (!(error instanceof MonitorBlock)) throw error;
    const edition = await mappedEdition();
    const code = error.code === "notice" && !observed.corrections.length && !observed.uncertainTerms ? error.code
      : await holdConfirmed(error.code, edition, error.scopes);
    return resultFor("review", code, { ...meta, editionId: edition?.id, alertFingerprint: observed.watchFingerprint });
  }
  const semanticFingerprint = digest(JSON.stringify([extracted.noteFingerprint, observed.applicableTerms]));
  const verified = { ...meta, semanticFingerprint };
  let edition = await mappedEdition();
  if (!edition?.activeRevisionId) return resultFor("review", "edition_not_mapped", verified);
  const current = await revisions.getStandardRevision(edition.id, edition.activeRevisionId);
  const editionMeta = { ...verified, editionId: edition.id };
  // Keep the most recent independently validated baseline through any sequence of unverified notices.
  const accepted = (await client.query(`SELECT semantic_fingerprint FROM standard_monitor_checks WHERE source_id=$1
    AND revision_id=$2 AND edition_id=$3 AND successful_fetch
    AND status IN ('validated','published') ORDER BY finished_at DESC LIMIT 1`,
  [source.id, edition.activeRevisionId, edition.id])).rows[0];
  if (observed.alert || (accepted && accepted.semantic_fingerprint !== semanticFingerprint)) {
    const code = observed.corrections.length || (accepted && accepted.semantic_fingerprint !== semanticFingerprint)
      ? await holdConfirmed("notice", edition) : "notice";
    return resultFor("review", code, { ...editionMeta, alertFingerprint: semanticFingerprint });
  }
  if (keys(current.rows) !== keys(extracted.rows)) {
    const code = await holdConfirmed("review_changes", edition);
    return resultFor("review", code, editionMeta);
  }
  const before = new Map(current.rows.map((row) => [JSON.stringify(shape(row)), row.timeMs]));
  const differences = extracted.rows.filter((row) => before.get(JSON.stringify(shape(row))) !== row.timeMs);
  if (source.pdfCounterpart) {
    const counterpart = assets.find(({ url }) => url === canonicalUrl(source.pdfCounterpart));
    const agreement = await verifyPdf(counterpart?.body, extracted.rows);
    if (agreement.code) {
      if (agreement.code === "paper_unavailable" && differences.length === 0) {
        return resultFor("review", agreement.code, editionMeta);
      }
      let scopes;
      if (agreement.code === "paper_unavailable") {
        scopes = differences;
      } else if (agreement.scopes?.length) {
        scopes = [...agreement.scopes, ...differences];
      }
      const code = await holdConfirmed(agreement.code, edition, scopes);
      return resultFor("review", code, editionMeta);
    }
  }
  if (!differences.length) return { status: "validated", ...editionMeta, revisionId: edition.activeRevisionId };
  if (observeOnly) return resultFor("review", "review_changes", editionMeta);
  // A first observed change gets a draft, even with auto enabled. A row-identical baseline arms later automatic changes.
  const rechecked = await collect(client, checkId, source, fetcher, true, [], deadline);
  if (rechecked.fingerprint !== fingerprint) return resultFor("review", "mixed_versions", editionMeta);
  if (source.mode !== "eligible") {
    await holdForReview(revisions, edition, "review_changes", differences);
    return resultFor("review", "review_changes", editionMeta);
  }
  const verification = {
    passed: true, extractors: source.pdfCounterpart ? [...extracted.extractors, "pypdf-official-outline"] : extracted.extractors,
    rowCount: extracted.rows.length,
    sourceHashes: assets.map(({ sha256 }) => sha256), season: source.profile.season, round: source.profile.round,
    courses: source.edition.courses,
  };
  const evidence = assets.map(({ title, url, observedAt, sha256, body, pages, mediaType }) => ({
    title, url, observedAt: dateString(observedAt), sha256, bodyBase64: body.toString("base64"), verification, pages, mediaType,
  }));
  const reason = "日本水泳連盟の公式標準記録表を2経路で照合し、再取得で同一原本を確認";
  const outlier = differences.some((row) => Math.abs(before.get(JSON.stringify(shape(row))) - row.timeMs) / row.timeMs > 0.03);
  const canPublish = Boolean(accepted?.semantic_fingerprint && auto && !outlier && !edition.held);
  if (!canPublish) edition = await holdForReview(revisions, edition, "review_changes", differences);
  const revision = await revisions.stageStandardRevision({ editionId: edition.id, expectedVersion: edition.version, actor, reason, origin: "monitor", evidence, rows: extracted.rows });
  const draft = { ...editionMeta, revisionId: revision.id };
  if (!canPublish) {
    return resultFor("staged", "review_changes", draft);
  }
  await revisions.publishStandardRevision({ editionId: edition.id, revisionId: revision.id, expectedVersion: edition.version, actor, reason, mode: "automatic" });
  return { status: "published", ...draft };
}

async function finish(client, checkId, sourceId, result) {
  await client.query("BEGIN");
  try {
    const previous = transient.includes(result.code) ? (await client.query(`SELECT status FROM standard_monitor_checks
      WHERE source_id=$1 AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`, [sourceId])).rows[0] : null;
    if (result.code && (!transient.includes(result.code) || previous?.status === "failed")) {
      const alertFingerprint = result.alertFingerprint ?? result.fingerprint ?? result.code;
      await client.query(`INSERT INTO standard_monitor_alerts (source_id,code,fingerprint,message,check_id) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (source_id,code,fingerprint) WHERE resolved_at IS NULL OR acknowledged_by IS NOT NULL DO NOTHING`,
      [sourceId, result.code, alertFingerprint, result.message, checkId]);
    }
    if (result.successfulFetch) await client.query(`UPDATE standard_monitor_alerts SET resolved_at=now()
      WHERE source_id=$1 AND resolved_at IS NULL AND (code=ANY($2) OR $3 IN ('validated','published'))`,
    [sourceId, [...transient, "weekly_mismatch", "mixed_versions"].filter((code) => code !== result.code), result.status]);
    await client.query(`UPDATE standard_monitor_checks SET finished_at=now(), status=$2, message=$3, fingerprint=$4,
      semantic_fingerprint=$5, edition_id=$6, revision_id=$7, successful_fetch=$8 WHERE id=$1`,
    [checkId, result.status, result.message ?? null, result.fingerprint ?? null, result.semanticFingerprint ?? null,
      result.editionId ?? null, result.revisionId ?? null, result.successfulFetch ?? false]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export function monitorObservationOnlyEnabled() {
  return process.env.STANDARDS_MONITOR_OBSERVE_ONLY !== "0";
}

export function createMonitorService(pool, { fetcher = fetch, allowedAuto = [], revisions, observeOnly = monitorObservationOnlyEnabled(), verifyPdf = verifyJapanOpenPdf } = {}) {
  async function queueSource(source, requestBy) {
    const requested = (await pool.query(`INSERT INTO standard_monitor_checks (source_id,requested_by) VALUES ($1,$2)
      ON CONFLICT (source_id) WHERE finished_at IS NULL DO UPDATE SET requested_by=CASE WHEN excluded.requested_by=$3
      THEN standard_monitor_checks.requested_by ELSE excluded.requested_by END RETURNING id`, [source.id, requestBy, actor])).rows[0];
    return requested.id;
  }

  async function executeSource(source, checkId, options = {}) {
    const client = await pool.connect();
    let locked = false;
    try {
      locked = (await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [`standards-monitor:${source.id}`])).rows[0].locked;
      if (!locked) return { status: "in_progress", checkId };
      const pending = (await client.query(`UPDATE standard_monitor_checks SET status='running', started_at=now()
        WHERE id=$1 AND finished_at IS NULL RETURNING requested_by`, [checkId])).rows[0];
      if (!pending) return { status: "completed", checkId };
      const assets = [];
      let result;
      try {
        const query = client.query.bind(client);
        // Use the same client for revision transactions while the source advisory lock is held.
        const revisionService = revisions ?? createStandardRevisionService({
          query, connect: async () => ({ query, release: () => {} }),
        });
        result = await analyze({ client, checkId, source, fetcher, revisions: revisionService, assets,
          force: options.force || pending.requested_by !== actor,
          auto: Boolean(options.expectedFingerprint) && allowedAuto.includes(source.id),
          observeOnly: observeOnly || options.observeOnly, verifyPdf, expectedFingerprint: options.expectedFingerprint });
      } catch (error) {
        const code = (error instanceof MonitorBlock && error.code) || (typeof error?.code === "string" && /^(conflict|unverified|withdrawn|not_effective|already_seen|ambiguous)$/.test(error.code) ? "update_conflict" : "fetch_failed");
        result = resultFor(code === "update_conflict" ? "review" : "failed", code, {
          successfulFetch: code === "update_conflict",
          fingerprint: code === "update_conflict" ? digest(JSON.stringify(assets.map((asset) => asset.sha256))) : undefined,
        });
      }
      await finish(client, checkId, source.id, result);
      return { status: "completed", checkId, outcome: result.status, fingerprint: result.watchFingerprint, code: result.code };
    } finally {
      try {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`standards-monitor:${source.id}`]);
        client.release();
      } catch (error) {
        client.release(true);
        throw error;
      }
    }
  }

  async function checkSource(source, options = {}) {
    if (options.trial) {
      try {
        const deadline = AbortSignal.timeout(25_000);
        const { watchFingerprint } = await collectMonitorObservation({
          source, fetchAsset: (url) => fetchOfficialAsset(url, { fetcher, force: true, deadline }),
        });
        const matches = watchFingerprint === options.expectedFingerprint;
        return { status: "completed", outcome: matches ? "validated" : "review", fingerprint: watchFingerprint,
          code: matches ? undefined : "weekly_mismatch" };
      } catch {
        return { status: "completed", outcome: "failed", code: "fetch_failed" };
      }
    }
    return executeSource(source, await queueSource(source, actor), options);
  }

  async function enqueueMonitorCheck(sourceId, requestBy) {
    const source = monitorSourceById.get(sourceId);
    if (!source) return null;
    const checkId = await queueSource(source, requestBy);
    let timer;
    try {
      return await Promise.race([
        executeSource(source, checkId),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ status: "queued", checkId }), 9000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function getMonitorAdminStatus() {
    const sourceIds = monitorSources.map(({ id }) => id);
    const [checks, successes, observations, alerts, alertArtifacts] = await Promise.all([
      pool.query(`SELECT DISTINCT ON (source_id) source_id, id, status, finished_at, message, edition_id, revision_id,
        (SELECT finished_at FROM standard_monitor_checks prior WHERE prior.source_id=latest.source_id AND prior.finished_at IS NOT NULL
         ORDER BY prior.finished_at DESC LIMIT 1) AS last_check_at
        FROM standard_monitor_checks latest ORDER BY source_id, created_at DESC`),
      pool.query(`SELECT configured.source_id, successful.finished_at AS observed_at
        FROM unnest($1::text[]) AS configured(source_id) CROSS JOIN LATERAL (
          SELECT finished_at FROM standard_monitor_checks WHERE source_id=configured.source_id
          AND successful_fetch AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1
        ) AS successful`, [sourceIds]),
      pool.query(`SELECT DISTINCT ON (configured.source_id,o.url) configured.source_id,o.id,o.title,o.url,o.sha256,o.observed_at
        FROM unnest($1::text[]) AS configured(source_id) CROSS JOIN LATERAL (
          SELECT p.id FROM standard_monitor_checks p WHERE p.source_id=configured.source_id AND p.finished_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM standard_monitor_observations a WHERE a.check_id=p.id)
          ORDER BY p.finished_at DESC LIMIT 1
        ) AS latest JOIN standard_monitor_observations o ON o.check_id=latest.id
        ORDER BY configured.source_id,o.url,o.observed_at DESC`, [sourceIds]),
      pool.query(`SELECT id, source_id, code, message, created_at, notified_at, last_attempt_at FROM standard_monitor_alerts
        WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100`),
      pool.query(`SELECT DISTINCT ON (a.id,o.url) a.id AS alert_id,o.id,o.url,o.title,o.sha256,o.observed_at
        FROM (SELECT id,check_id FROM standard_monitor_alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 100) a
        JOIN standard_monitor_observations o ON o.check_id=a.check_id ORDER BY a.id,o.url,o.observed_at DESC`),
    ]);
    const latest = new Map(checks.rows.map((row) => [row.source_id, row]));
    const lastSuccess = new Map(successes.rows.map((row) => [row.source_id, row.observed_at]));
    const archiveLink = (row) => ({ url: row.url, title: row.title, sha256: row.sha256, observedAt: dateString(row.observed_at),
      archiveUrl: `/api/admin/monitor/artifacts/${row.id}` });
    return {
      sources: monitorSources.map(({ id, title, group, url, mode }) => {
        const check = latest.get(id);
        return { id, title, group, url, mode, status: check?.status ?? "never", checkedAt: dateString(check?.last_check_at),
          lastSuccessAt: dateString(lastSuccess.get(id)), message: check?.message ?? null, editionId: check?.edition_id ?? null,
          revisionId: check?.revision_id ?? null, artifacts: observations.rows.filter((row) => row.source_id === id)
            .map(archiveLink),
        };
      }),
      alerts: alerts.rows.map((item) => ({ id: item.id, sourceId: item.source_id, code: item.code, message: item.message,
        createdAt: dateString(item.created_at), notificationStatus: item.notified_at ? "sent" : item.last_attempt_at ? "retry" : "pending",
        artifacts: alertArtifacts.rows.filter((row) => row.alert_id === item.id).map(archiveLink) })),
    };
  }

  async function getMonitorArtifact(id) {
    if (!uuid.test(id)) return null;
    return (await pool.query(`SELECT b.body, o.sha256, o.media_type AS "mediaType" FROM standard_monitor_observations o
      INNER JOIN standard_monitor_bodies b USING (sha256) WHERE o.id=$1`, [id])).rows[0] ?? null;
  }

  async function acknowledgeMonitorAlert(id, requestBy) {
    if (!uuid.test(id)) return false;
    const result = await pool.query(`UPDATE standard_monitor_alerts SET resolved_at=COALESCE(resolved_at,now()),
      acknowledged_by=COALESCE(acknowledged_by,$2) WHERE id=$1 AND (resolved_at IS NULL OR acknowledged_by IS NOT NULL) RETURNING id`, [id, requestBy]);
    return result.rows.length === 1;
  }

  return { checkSource, enqueueMonitorCheck, getMonitorAdminStatus, getMonitorArtifact, acknowledgeMonitorAlert };
}
