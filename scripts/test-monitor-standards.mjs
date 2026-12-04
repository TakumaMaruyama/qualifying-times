import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Pool } from "pg";
import { monitorSourceById, monitorSources } from "../data/monitor-sources.mjs";
import { fetchOfficialAsset } from "../src/lib/monitor-fetch.mjs";
import { digest, extractStandardHtml, htmlSummary } from "../src/lib/monitor-parse.mjs";
import { verifyJapanOpenPdf } from "../src/lib/monitor-pdf.mjs";
import { createMonitorService } from "../src/lib/monitor-runner.mjs";
import { createStandardRevisionService } from "../src/lib/standard-revision-store.mjs";
import { gatherWeeklySources } from "./monitor-weekly.mjs";

assert.equal(monitorSources.filter((item) => item.group === "regional").length, 25);
assert.equal(monitorSources.filter((item) => item.group === "shared").length, 2);
assert.equal(monitorSourceById.size, monitorSources.length);
assert.deepEqual(new Set(monitorSources.filter((source) => source.mode === "shadow").map(({ id }) => id)), new Set(["kyushu-cup", "joc-summer-2026", "hamanawan"]));
assert.deepEqual(new Set(monitorSources.filter((source) => source.notificationOnly).map(({ id }) => id)),
  new Set(["joc-summer-2026", "joc-spring-2026"]));

const source = monitorSourceById.get("japan-open-2026");
const standings = JSON.parse(readFileSync(new URL("../data/standards/national-current.json", import.meta.url))).meets;
const htmlResponse = (value) => new Response(value, { headers: { "content-type": "text/html; charset=UTF-8", etag: '"revision"' } });
const strokes = { FR: "自由形", BK: "背泳ぎ", BR: "平泳ぎ", FL: "バタフライ", IM: "個人メドレー" };
const seedFor = (item) => standings.filter((meet) => meet.name === item.edition.name && meet.season === item.edition.season)
  .flatMap((meet) => meet.rows.map((row) => ({ ...row, course: meet.course })));
const rowsFromSeed = seedFor(source);
const courseColumns = [["M", "SCM"], ["M", "LCM"], ["F", "SCM"], ["F", "LCM"]];
const rowKey = (row) => [row.eventCode, row.ageMin, row.ageMax, row.gender, row.course].join(":");
const times = new Map(rowsFromSeed.map((row) => [[row.event_code, row.gender, row.course].join(":"), row.time]));
const head = '<thead><tr><th rowspan="2">距離</th><th colspan="2">男子</th><th colspan="2">女子</th></tr><tr><th>短水路</th><th>長水路</th><th>短水路</th><th>長水路</th></tr></thead>';
const headings = Object.values(strokes).map((stroke, index) => '<a href="#anc' + (index + 1) + '">' + stroke + '</a>').join("");
const blocks = Object.entries(strokes).map(([code, stroke], index) => {
  const roster = [...new Set(rowsFromSeed.filter((row) => row.event_code.startsWith(code + "_")).map((row) => row.event_code))];
  const rows = roster.map((event) => {
    const numbers = courseColumns.map(([gender, course]) => times.get([event, gender, course].join(":")) ?? "-----");
    return '<tr><th>' + event.split("_")[1] + 'm</th>' + numbers.map((time) => '<td>' + time + '</td>').join("") + '</tr>';
  }).join("");
  return '<div class="block" id="anc' + (index + 1) + '"><h3>' + stroke + '</h3><table class="record-table">' + head + '<tbody>' + rows + '</tbody></table></div>';
}).join("");
const initial = '<!doctype html><html><head><title>ジャパンオープン2026（50m）</title></head><body><main><div class="article-main"><h2>ジャパンオープン2026（50m）</h2>'
  + headings + '<div class="record-section repeat-field">' + blocks + '<p>※1/100秒までを対象とする。</p></div></div><div class="side-container"></div></main></body></html>';
const expected = extractStandardHtml(initial, source.profile).rows;
assert.equal(expected.length, 64);
assert.equal(new Set(expected.map(rowKey)).size, 64);
assert.throws(() => extractStandardHtml(initial.replace("男子", "女子").replace("女子</th><th colspan=\"2\">女子", "女子</th><th colspan=\"2\">男子"), source.profile), { code: "course_layout" });
assert.throws(() => extractStandardHtml(initial.replace("<th>短水路</th><th>長水路</th>", "<th>長水路</th><th>短水路</th>"), source.profile), { code: "course_layout" });
assert.throws(() => extractStandardHtml(initial.replace("<p>※", "<div><strong>適用条件変更</strong></div><p>※"), source.profile), { code: "notice" });
assert.throws(() => extractStandardHtml(initial.replace("</h2>", "</h2><h3>高校生以下のみ</h3>").replace("22.28", "22.27"), source.profile), { code: "layout" });
assert.throws(() => extractStandardHtml(initial.replace('">自由形</a>', '">高校生以下のみ</a>'), source.profile), { code: "notice" });
assert.throws(() => extractStandardHtml(initial.replace("<p>※", '<img src="/table.png"><p>※'), source.profile), { code: "image_or_embed" });
assert.throws(() => extractStandardHtml(initial.replace("22.28", "22,28"), source.profile), (error) => error.code === "time_format" && error.scopes[0].course === "SCM");
assert.throws(() => extractStandardHtml(initial.replace("2026（50m）</h2>", "2027（50m）</h2>"), source.profile), { code: "edition_mismatch" });
const changed = initial.replace("22.28", "22.27");
const smaller = htmlSummary(initial, source.url).standardTables;
assert.deepEqual(smaller, htmlSummary(initial.replace("</head>", "<script>visitCount=4;</script></head>"), source.url).standardTables);
assert.notDeepEqual(smaller, htmlSummary(changed, source.url).standardTables);
const body = Buffer.from(initial);
const cached = { url: source.url, sha256: digest(body), body, etag: '"revision"', lastFullAt: new Date(), mediaType: "text/html" };
const checked = await fetchOfficialAsset(source.url, { cached, fetcher: async (_url, init) => {
  assert.equal(init.headers.get("If-None-Match"), '"revision"');
  return new Response(null, { status: 304 });
} });
assert.equal(checked.revalidated, true);
assert.equal(checked.sha256, cached.sha256);
await assert.rejects(() => fetchOfficialAsset(source.url, { force: true, fetcher: async () => Response.redirect("https://example.com") }), { code: "redirect" });

const db = await PGlite.create();
const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url)));
let server;
let pool;
try {
  for (const entry of journal.entries) await db.exec(readFileSync(new URL("../drizzle/" + entry.tag + ".sql", import.meta.url), "utf8"));
  server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 8 });
  await server.start();
  const connectionString = "postgresql://postgres:postgres@" + server.getServerConn() + "/postgres";
  pool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 4000 });
  const revisions = createStandardRevisionService(pool);
  const manual = await revisions.stageStandardRevision({ edition: source.edition, expectedVersion: 0, origin: "manual",
    actor: "test", reason: "Fixture baseline", evidence: [{ title: source.title, url: source.url }], rows: expected });
  await revisions.publishStandardRevision({ editionId: manual.editionId, revisionId: manual.id, expectedVersion: 0, mode: "manual", actor: "test", reason: "Fixture baseline" });
  let responses = [initial];
  const demoPdf = Buffer.from("%PDF-1.7 test-double");
  let paperCode;
  let identifyPaperScope = true;
  const fetcher = async (url) => {
    if (url === new URL(source.pdfCounterpart).href) return new Response(demoPdf, { headers: { "content-type": "application/pdf" } });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (!next) return new Response("", { status: 502 });
    return htmlResponse(next);
  };
  const monitor = createMonitorService(pool, { fetcher, allowedAuto: [source.id],
    observeOnly: false, verifyPdf: async (_body, rows) => ({ code: paperCode, scopes: identifyPaperScope ? rows.slice(0, 1) : undefined }) });
  const update = async (html, outcome) => {
    responses = Array.isArray(html) ? html : [html];
    assert.equal((await monitor.enqueueMonitorCheck(source.id, "test-admin")).outcome, outcome);
  };
  assert.equal(await monitor.enqueueMonitorCheck("unregistered", "test-admin"), null);
  const observeOnly = createMonitorService(pool, { fetcher, observeOnly: true, verifyPdf: async () => ({}) });
  responses = [changed];
  assert.equal((await observeOnly.enqueueMonitorCheck(source.id, "test-admin")).outcome, "review");
  const unarmed = await observeOnly.getMonitorAdminStatus();
  assert.equal(unarmed.sources.find(({ id }) => id === source.id).revisionId, null);
  await update(initial, "validated");
  responses = [initial];
  const [initialProof] = await gatherWeeklySources([source], fetcher);
  const totalChecks = async () => (await pool.query("SELECT count(*)::int AS count FROM standard_monitor_checks")).rows[0].count;
  const beforeTrial = await totalChecks();
  assert.equal((await monitor.checkSource(source, { trial: true, expectedFingerprint: initialProof.fingerprint })).outcome, "validated");
  assert.equal(await totalChecks(), beforeTrial);
  responses = [changed];
  const mismatched = await monitor.checkSource(source, { force: true, expectedFingerprint: initialProof.fingerprint });
  assert.equal(mismatched.code, "weekly_mismatch");
  assert.notEqual(mismatched.fingerprint, initialProof.fingerprint);
  assert.equal((await revisions.getRevisionState(manual.editionId)).activeRevisionId, manual.id);
  assert.equal((await pool.query("SELECT successful_fetch FROM standard_monitor_checks WHERE id=$1", [mismatched.checkId])).rows[0].successful_fetch, false);
  await update([changed, initial], "review");
  const before = await revisions.getRevisionState(manual.editionId);
  assert.equal(before.held, false);
  responses = [changed];
  const [changedProof] = await gatherWeeklySources([source], fetcher);
  const checkedAgainstReport = await monitor.checkSource(source, { force: true, expectedFingerprint: changedProof.fingerprint });
  assert.equal(checkedAgainstReport.outcome, "published");
  assert.equal(checkedAgainstReport.fingerprint, changedProof.fingerprint);
  const after = await revisions.getRevisionState(manual.editionId);
  assert.notEqual(after.activeRevisionId, before.activeRevisionId);
  assert.equal(after.held, false);
  await update(null, "failed");
  assert.equal((await revisions.getRevisionState(manual.editionId)).held, false);
  assert.equal((await monitor.getMonitorAdminStatus()).alerts.filter(({ code }) => code === "fetch_failed").length, 0);
  await update(null, "failed");
  assert.equal((await monitor.getMonitorAdminStatus()).alerts.filter(({ code }) => code === "fetch_failed").length, 1);
  paperCode = "paper_unavailable";
  await update(changed, "review");
  assert.equal((await revisions.getRevisionState(manual.editionId)).held, false);
  await update(changed.replace("22.27", "22.26"), "review");
  assert.equal((await revisions.getRevisionState(manual.editionId)).held, true);
  paperCode = "paper_disagrees";
  await update(changed, "review");
  paperCode = undefined;
  await update(changed.replace("22.27", "22,27"), "review");
  await update(changed.replace("22.27", "22,27"), "review");
  const held = await revisions.getRevisionState(manual.editionId);
  assert.equal(held.held, true);
  assert.equal(held.holdScopes.length, 1);
  assert.equal(held.holdScopes[0].course, "SCM");
  assert.equal(held.holdScopes[0].eventCode, "FR_50");
  assert.equal(held.activeRevisionId, after.activeRevisionId);
  const dashboard = await monitor.getMonitorAdminStatus();
  const archived = dashboard.sources.find(({ id }) => id === source.id);
  assert.equal(archived.editionId, manual.editionId);
  assert.equal(archived.artifacts.length, 2);
  for (const artifact of archived.artifacts) {
    const archivedBytes = await monitor.getMonitorArtifact(artifact.archiveUrl.split("/").at(-1));
    assert.equal(digest(archivedBytes.body), artifact.sha256);
  }
  for (const id of ["joc-summer-2026", "joc-spring-2026"]) {
    const observed = monitorSourceById.get(id);
    let fixtureTime = "31.01";
    const observeJo = createMonitorService(pool, {
      observeOnly: false, allowedAuto: [id],
      revisions: { findStandardEdition() { assert.fail("A notification-only source must not look up a public edition"); } },
      fetcher: async (url) => new URL(url).pathname.endsWith(".pdf")
        ? new Response("%PDF-1.7\nfixture", { headers: { "content-type": "application/pdf" } })
        : htmlResponse(`<!doctype html><html><head><title>標準記録</title></head><body><main><table><tr><th>種目</th><th>標準記録</th></tr><tr><td>自由形</td><td>${fixtureTime}</td></tr></table></main></body></html>`),
    });
    const baseline = await observeJo.enqueueMonitorCheck(id, "test-operator");
    assert.equal(baseline.outcome, "baseline");
    fixtureTime = "31.02";
    const [accepted] = await gatherWeeklySources([observed], async (url) => new URL(url).pathname.endsWith(".pdf")
      ? new Response("%PDF-1.7\nfixture", { headers: { "content-type": "application/pdf" } })
      : htmlResponse(`<!doctype html><html><head><title>標準記録</title></head><body><main><table><tr><th>種目</th><th>標準記録</th></tr><tr><td>自由形</td><td>${fixtureTime}</td></tr></table></main></body></html>`));
    const update = await observeJo.checkSource(observed, { expectedFingerprint: accepted.fingerprint, force: true });
    assert.equal(update.outcome, "changed");
    const state = await observeJo.getMonitorAdminStatus();
    assert.ok(state.alerts.some((alert) => alert.sourceId === id && alert.code === "changed"));
    const watched = state.sources.find((item) => item.id === id);
    assert.equal(watched.editionId, null);
    assert.ok(watched.lastSuccessAt);
    assert.ok(watched.artifacts.length > 0);
  }
  assert.equal(dashboard.alerts.filter(({ code }) => code === "time_format").length, 1);
  assert.equal(dashboard.alerts.filter(({ code }) => code === "fetch_failed").length, 0);
  const alert = dashboard.alerts.find(({ code }) => code === "time_format");
  assert.equal(alert.artifacts.length, 2);
  assert.equal(await monitor.acknowledgeMonitorAlert(alert.id, "test-admin"), true);
  assert.equal(await monitor.acknowledgeMonitorAlert(alert.id, "unexpected-retry"), true);
  assert.equal((await pool.query("SELECT acknowledged_by FROM standard_monitor_alerts WHERE id=$1", [alert.id])).rows[0].acknowledged_by, "test-admin");
  assert.equal((await revisions.getRevisionState(manual.editionId)).version, held.version);
  await update(changed.replace("22.27", "22,27"), "review");
  assert.equal((await monitor.getMonitorAdminStatus()).alerts.filter(({ code }) => code === "time_format").length, 0);
  await update(changed.replace("22.27", "22,26"), "review");
  assert.equal((await monitor.getMonitorAdminStatus()).alerts.filter(({ code }) => code === "time_format").length, 1);

  const currentHold = await revisions.getRevisionState(manual.editionId);
  await revisions.holdStandardEdition({ editionId: manual.editionId, expectedVersion: currentHold.version,
    actor: "test", reason: "Reset the hold before testing corrections in both documents", held: false });
  paperCode = "paper_disagrees";
  // The PDF differs from the HTML on 50m only. Both official documents agree on the revised 100m time.
  const twoCorrections = changed.replace("22.27", "22.26").replace("48.90", "48.89");
  await update(twoCorrections, "review");
  const unionHold = await revisions.getRevisionState(manual.editionId);
  assert.equal(unionHold.activeRevisionId, after.activeRevisionId);
  assert.deepEqual(new Set(unionHold.holdScopes.map(rowKey)), new Set(["FR_50:0:99:M:SCM", "FR_100:0:99:M:SCM"]));
  identifyPaperScope = false;
  await update(twoCorrections, "review");
  const entireHold = await revisions.getRevisionState(manual.editionId);
  assert.equal(entireHold.held, true);
  assert.equal(entireHold.holdScopes, null);
  assert.equal(entireHold.activeRevisionId, after.activeRevisionId);

  await revisions.holdStandardEdition({ editionId: manual.editionId, expectedVersion: entireHold.version,
    actor: "test", reason: "Reset the hold before testing newly restricted eligibility", held: false });
  paperCode = undefined;
  responses = [changed.replace('">自由形</a>', '">高校生以下のみ</a>')];
  const [eligibilityProof] = await gatherWeeklySources([source], fetcher);
  assert.notEqual(eligibilityProof.fingerprint, changedProof.fingerprint);
  const eligibilityCheck = await monitor.checkSource(source, { force: true, expectedFingerprint: eligibilityProof.fingerprint });
  assert.equal(eligibilityCheck.code, "notice");
  const eligibilityHold = await revisions.getRevisionState(manual.editionId);
  assert.equal(eligibilityHold.held, true);
  assert.equal(eligibilityHold.holdScopes, null);
  assert.equal(eligibilityHold.activeRevisionId, after.activeRevisionId);

  await revisions.holdStandardEdition({ editionId: manual.editionId, expectedVersion: eligibilityHold.version,
    actor: "test", reason: "Reset the hold before testing conditions outside the article", held: false });
  responses = [changed.replace("</main>", "<h3>高校生以下のみ</h3></main>")];
  const [outsideProof] = await gatherWeeklySources([source], fetcher);
  assert.notEqual(outsideProof.fingerprint, changedProof.fingerprint);
  const outsideCheck = await monitor.checkSource(source, { force: true, expectedFingerprint: outsideProof.fingerprint });
  assert.equal(outsideCheck.code, "notice");
  const outsideHold = await revisions.getRevisionState(manual.editionId);
  assert.equal(outsideHold.held, true);
  assert.equal(outsideHold.holdScopes, null);

  if (process.env.MONITOR_TEST_JAPAN_OPEN_PDF) {
    const paper = readFileSync(process.env.MONITOR_TEST_JAPAN_OPEN_PDF);
    assert.deepEqual(await verifyJapanOpenPdf(paper, expected), {});
    const altered = expected.map((row, index) => index === 0 ? { ...row, timeMs: row.timeMs - 10 } : row);
    assert.equal((await verifyJapanOpenPdf(paper, altered)).code, "paper_disagrees");
  }
  const regional = monitorSourceById.get("western-age-group");
  const regionalBaseline = await revisions.stageStandardRevision({ edition: regional.edition, expectedVersion: 0, origin: "manual",
    actor: "test", reason: "Fixture baseline", evidence: [{ title: regional.title, url: regional.editionEvidenceUrls[0] }],
    rows: [{ ...expected[0], course: "ANY" }] });
  await revisions.publishStandardRevision({ editionId: regionalBaseline.editionId, revisionId: regionalBaseline.id, expectedVersion: 0, mode: "manual",
    actor: "test", reason: "Fixture baseline" });
  let publishedPdf = demoPdf;
  const regionalFetcher = async (url) => url.endsWith(".pdf")
    ? new Response(publishedPdf, { headers: { "content-type": "application/pdf" } }) : htmlResponse("<!doctype html><title>西日本年齢別</title><p>競技大会</p>");
  const observationEnv = "STANDARDS_MONITOR_OBSERVE_ONLY";
  const savedObservationSetting = process.env[observationEnv];
  function regionalMonitorWithSetting(value) {
    if (value === undefined) delete process.env[observationEnv];
    else process.env[observationEnv] = value;
    try {
      return createMonitorService(pool, { fetcher: regionalFetcher });
    } finally {
      if (savedObservationSetting === undefined) delete process.env[observationEnv];
      else process.env[observationEnv] = savedObservationSetting;
    }
  }
  const defaultRegionalMonitor = regionalMonitorWithSetting(undefined);
  const regularRegionalMonitor = regionalMonitorWithSetting("0");
  assert.equal((await defaultRegionalMonitor.enqueueMonitorCheck(regional.id, "test")).outcome, "baseline");
  publishedPdf = Buffer.from("%PDF-1.7 revised-test-double");
  const [regionalProof] = await gatherWeeklySources([regional], regionalFetcher);
  const observeRegionalChange = [
    () => defaultRegionalMonitor.enqueueMonitorCheck(regional.id, "test"),
    () => regionalMonitorWithSetting("1").checkSource(regional, { expectedFingerprint: regionalProof.fingerprint }),
    () => regionalMonitorWithSetting("").checkSource(regional, { expectedFingerprint: regionalProof.fingerprint }),
    () => regionalMonitorWithSetting("false").checkSource(regional, { expectedFingerprint: regionalProof.fingerprint }),
    () => regularRegionalMonitor.checkSource(regional, { expectedFingerprint: regionalProof.fingerprint, observeOnly: true }),
  ];
  for (const observeChange of observeRegionalChange) {
    const observation = await observeChange();
    assert.equal(observation.code, "notice");
    const duringObservation = await revisions.getRevisionState(regionalBaseline.editionId);
    assert.equal(duringObservation.held, false);
    assert.equal(duringObservation.activeRevisionId, regionalBaseline.id);
  }
  const regularCheck = await regularRegionalMonitor.checkSource(regional, { expectedFingerprint: regionalProof.fingerprint });
  assert.equal(regularCheck.code, "notice");
  const heldState = await revisions.getRevisionState(regionalBaseline.editionId);
  assert.equal(heldState.held, true);
  assert.equal(heldState.holdScopes, null);
  assert.equal(heldState.activeRevisionId, regionalBaseline.id);
  assert.equal((await regularRegionalMonitor.enqueueMonitorCheck(regional.id, "test")).outcome, "unchanged");
  const regionalAlerts = (await regularRegionalMonitor.getMonitorAdminStatus()).alerts.filter((alert) => alert.sourceId === regional.id);
  assert.equal(regionalAlerts.length, 1);
  assert.equal(regionalAlerts[0].code, "notice");
  assert.ok(regionalAlerts[0].artifacts.some(({ sha256 }) => sha256 === digest(publishedPdf)));
  if (process.env.MONITOR_TEST_HOKKAIDO_ROOT) {
    const root = process.env.MONITOR_TEST_HOKKAIDO_ROOT;
    const hokkaido = monitorSourceById.get("hokkaido-new-year");
    const files = ["standards-monitor-hokkaido.html", "standards-monitor-hokkaido-outline.pdf", "standards-monitor-hokkaido-records.pdf"];
    const original = new Map([hokkaido, ...hokkaido.documents].map((item, index) => [
      new URL(item.url).href, readFileSync(root + "/" + files[index]),
    ]));
    const hokkaidoMonitor = createMonitorService(pool, { fetcher: async (url) => {
      const body = original.get(url);
      if (!body) return new Response(null, { status: 404 });
      return new Response(body, { headers: { "content-type": url.endsWith(".pdf") ? "application/pdf" : "text/html" } });
    } });
    assert.equal((await hokkaidoMonitor.enqueueMonitorCheck(hokkaido.id, "official-fixture")).outcome, "review");
    const state = await hokkaidoMonitor.getMonitorAdminStatus();
    const details = state.sources.find(({ id }) => id === hokkaido.id);
    assert.equal(details.editionId, null);
    assert.equal(details.revisionId, null);
    assert.equal(details.artifacts.length, original.size);
    assert.ok(state.alerts.some((item) => item.sourceId === hokkaido.id && item.code === "notice"));
    assert.ok(htmlSummary(original.get(hokkaido.url).toString("utf8"), hokkaido.url, hokkaido.match)
      .corrections.some((note) => /女子800m.*男子1500m/.test(note)));
  }

  if (process.env.MONITOR_TEST_OFFICIAL_ROOT) {
    const dir = process.env.MONITOR_TEST_OFFICIAL_ROOT;
    const pdfFixtures = {
      "kyushu-cup": ["fukuoka.html", "kyushu.pdf"],
      "joc-summer-2026": ["jo.html", "jo-notices.html", "jo-official.pdf", "jo-summer-terms.pdf"],
      hamanawan: ["hamanawan.pdf", "shizuoka.html"],
    };
    for (const [key, files] of Object.entries(pdfFixtures)) {
      const entry = monitorSourceById.get(key);
      const documents = [entry, ...(entry.notices ?? []), ...(entry.documents ?? [])];
      const fixtures = new Map(documents.map((doc, index) => [new URL(doc.url).href, files[index]]));
      const isolated = createMonitorService(pool, { observeOnly: true, fetcher: async (url) => {
        const file = fixtures.get(url);
        if (!file) return new Response(null, { status: 404 });
        const bytes = readFileSync(dir + "/" + file);
        return new Response(bytes, { headers: { "content-type": file.endsWith(".pdf") ? "application/pdf" : "text/html" } });
      } });
      assert.ok(["baseline", "review", "changed"].includes((await isolated.enqueueMonitorCheck(key, "official-fixture")).outcome));
      const downloaded = (await isolated.getMonitorAdminStatus()).sources.find(({ id }) => id === key);
      for (const file of files) assert.ok(downloaded.artifacts.some(({ sha256 }) => sha256 === digest(readFileSync(dir + "/" + file))));
      console.log(key, downloaded.artifacts.map(({ title, sha256 }) => ({ title, sha256 })));
    }
  }
} finally {
  await pool?.end();
  await server?.stop();
  await db.close();
}
console.log("Standards monitor parsing, revision, hold, retrieval and archive checks passed.");
