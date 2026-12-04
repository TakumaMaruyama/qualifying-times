import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { createStandardRevisionService } from "../src/lib/standard-revision-store.mjs";

// Always use an isolated, in-memory database, even if DATABASE_URL is set.
const database = await PGlite.create();
const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
const preview = process.argv.includes("--preview");
const production = preview && process.argv.includes("--production");
const snapshotIndex = process.argv.indexOf("--snapshot");
const snapshot = snapshotIndex === -1 ? null : JSON.parse(readFileSync(process.argv[snapshotIndex + 1], "utf8"));
const baseline = snapshotIndex === -1 ? null : JSON.parse(readFileSync(process.argv[snapshotIndex + 2], "utf8"));
const applyMigration = (entry) => database.exec(readFileSync(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
const revisionMigrationIndex = journal.entries.findIndex(({ tag }) => tag.endsWith("_standard_revisions"));
assert.ok(revisionMigrationIndex > 0, "The revision migration must be present");
const firstMigrations = preview || snapshot ? journal.entries : journal.entries.slice(0, revisionMigrationIndex);
for (const entry of firstMigrations) await applyMigration(entry);
// Match pg.Pool's default capacity so concurrent UI searches can use this disposable DB.
const socket = new PGLiteSocketServer({ db: database, host: "127.0.0.1", port: 55439, maxConnections: 10 });
await socket.start();
const env = {
  ...process.env,
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:55439/postgres",
  ADMIN_PASSWORD: "disposable-standards-test",
  STANDARDS_WEEKLY_MODE: preview ? process.env.STANDARDS_WEEKLY_MODE : "production",
  STANDARDS_MONITOR_WEBHOOK_URL: "",
  STANDARDS_MONITOR_AUTOPUBLISH: "",
};
let app;
let closing;

function close() {
  if (!closing) {
    closing = (async () => {
      if (app && app.exitCode === null && app.signalCode === null) {
        app.kill("SIGTERM");
        await once(app, "exit");
      }
      await socket.stop();
      await database.close();
    })();
  }
  return closing;
}
process.once("SIGINT", async () => { await close(); process.exit(0); });
process.once("SIGTERM", async () => { await close(); process.exit(0); });

function storedRows(snapshot) {
  return snapshot.flatMap(({ standards }) => standards.map((row) => JSON.stringify([
    row.id, row.meet_id, row.revision_id, row.gender, row.event_code, row.region,
    row.age_min, row.age_max, row.grade_min, row.grade_max, row.time_ms,
  ]))).sort();
}

async function restorePublicSnapshot(snapshot) {
  const editions = new Map();
  for (const member of snapshot) {
    const group = editions.get(member.meet.edition_id) ?? [];
    group.push(member);
    editions.set(member.meet.edition_id, group);
  }
  for (const members of editions.values()) {
    const { meet } = members[0];
    const records = members.flatMap(({ meet, standards }) => standards.map((row) => ({
      id: row.id, meetId: row.meet_id, course: meet.course, gender: row.gender, eventCode: row.event_code,
      region: row.region, ageMin: row.age_min, ageMax: row.age_max, gradeMin: row.grade_min, gradeMax: row.grade_max,
      timeMs: row.time_ms, sourceId: row.source_id, createdAt: row.created_at, updatedAt: row.updated_at,
    })));
    const memberRecords = members.map(({ meet }) => ({
      id: meet.id, course: meet.course, metadata: meet.metadata_json, meetDate: meet.meet_date,
      meetEndDate: meet.meet_end_date, createdAt: meet.created_at,
    }));
    const origin = meet.evidence.some(({ kind }) => kind !== "legacy_reference") ? "manual" : "legacy";
    await database.query(`INSERT INTO standard_editions
      (id,level,season,name,venue,district,identity_key,version,held,hold_scopes,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$1::uuid::text,$7,$8,$9,$10)`,
    [meet.edition_id, meet.level, meet.season, meet.name, meet.venue, meet.district, meet.edition_version,
      meet.held, meet.hold_scopes === null ? null : JSON.stringify(meet.hold_scopes), meet.updated_at]);
    await database.query(`INSERT INTO standard_revisions
      (id,edition_id,base_version,status,origin,actor,reason,effective_on,members,records,evidence,public_evidence,changes)
      VALUES ($1,$2,0,'published',$3,'snapshot-test','isolated public snapshot',$4,$5,$6,'[]',$7,'{}')`,
    [meet.revision_id, meet.edition_id, origin, meet.effective_on, JSON.stringify(memberRecords), JSON.stringify(records),
      JSON.stringify(meet.evidence)]);
    await database.query(`UPDATE standard_editions
      SET active_revision_id = $1, display_revision_id = $1 WHERE id = $2`, [meet.revision_id, meet.edition_id]);
  }
}

async function verifyPublicSnapshot(baseUrl, snapshot, baseline) {
  const request = { gender: "M", course: "ANY", prefecture: "46", targetAges: [9, 10, 11, 12, 13, 14, 15, 16, 17] };
  const response = await fetch(`${baseUrl}/api/search`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const current = await response.json();
  const old = baseline.results.national.flatMap((meet) => meet.items
    .filter(({ status }) => status === "review").map((item) => ({ meet, item })));
  assert.equal(old.length, 945, "The public baseline must contain the reported 945 national review cells");
  const reasons = {};
  const unresolved = [];
  for (const { meet, item } of old) {
    const result = current.results.national.find(({ meet_id }) => meet_id === meet.meet_id);
    const min = item.age === 9 ? 0 : item.age;
    const max = item.age === 17 ? 120 : item.age;
    const candidateRows = result?.official_rows.filter((row) => !row.reference && row.time !== null
      && row.event_code === item.event_code && row.age_min <= max && row.age_max >= min) ?? [];
    if (candidateRows.length === 0) {
      unresolved.push({ meet: meet.meet_name, course: meet.meet_course, event: item.event_code, age: item.age });
      continue;
    }
    const reason = candidateRows.some((row) => row.grade_min !== null || row.grade_max !== null)
      ? "grade condition" : item.age_range || candidateRows.some((row) => row.age_min > min || row.age_max < max)
        ? "age bucket intersects official class" : "other overlapping scope";
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  assert.deepEqual(unresolved, [], "Each legacy review cell must map to a displayed official threshold or conditional candidate");
  for (const [level, meets] of Object.entries(baseline.results)) {
    const legacyItems = new Map(current.results[level].map(({ meet_id, items }) => [meet_id, items]));
    assert.equal(legacyItems.size, meets.length, `${level} legacy meet count`);
    for (const { meet_id, items } of meets) assert.deepEqual(legacyItems.get(meet_id), items, `${level} ${meet_id} legacy cells`);
  }
  const { rows } = await database.query("SELECT to_jsonb(s) AS standard FROM published_standards s");
  assert.equal(rows.length, 7444, "All published thresholds in the snapshot must be retained");
  assert.deepEqual(storedRows([{ standards: rows.map(({ standard }) => standard) }]), storedRows(snapshot));
  console.log(`Public snapshot passed: ${snapshot.length} members, ${rows.length} unchanged stored rows and scopes, ${old.length} legacy national review cells explained by: ${JSON.stringify(reasons)}.`);
}

try {
  if (preview) {
    const seed = spawn(process.execPath, ["scripts/seed.mjs"], { env, stdio: "inherit" });
    const [code] = await once(seed, "exit");
    assert.equal(code, 0, "Preview seed must succeed");
    if (production) {
      // Exercise the actual deployment build after seeding the disposable DB.
      const build = spawn("npm", ["run", "build"], { env, stdio: "inherit" });
      const [buildCode] = await once(build, "exit");
      assert.equal(buildCode, 0, "Production build must succeed");
    }
  } else if (snapshot) {
    await restorePublicSnapshot(snapshot);
  } else {
    // A newer unrelated meet must not hide another meet's latest edition.
    // A newer edition removing an age/gender must not resurrect old rows.
    await database.exec(`
      INSERT INTO meets (id, level, season, course, name, meet_date, metadata_json) VALUES
      ('00000000-0000-4000-8000-000000000001','national',2024,'SCM','大会A','2028-01-01','{"venue":"非表示"}'),
      ('00000000-0000-4000-8000-000000000002','national',2025,'SCM','大会A','2020-01-01',NULL),
      ('00000000-0000-4000-8000-000000000003','national',2024,'LCM','大会A',NULL,NULL),
      ('00000000-0000-4000-8000-000000000004','kyushu',2026,'ANY','大会B',NULL,NULL),
      ('00000000-0000-4000-8000-000000000005','kagoshima',2023,'ANY','大会C',NULL,NULL),
      ('00000000-0000-4000-8000-000000000006','national',2024,'ANY','大会D',NULL,NULL),
      ('00000000-0000-4000-8000-000000000007','national',2025,'ANY','大会D',NULL,NULL);
      INSERT INTO standards (meet_id, gender, age_min, age_max, event_code, time_ms) VALUES
      ('00000000-0000-4000-8000-000000000001','M',9,17,'FR_50',30000),
      ('00000000-0000-4000-8000-000000000002','M',11,12,'FR_50',29000),
      ('00000000-0000-4000-8000-000000000003','M',9,17,'FR_50',31000),
      ('00000000-0000-4000-8000-000000000004','M',9,17,'FR_50',35000),
      ('00000000-0000-4000-8000-000000000005','M',9,17,'FR_50',40000),
      ('00000000-0000-4000-8000-000000000006','F',9,17,'FR_50',32000),
      ('00000000-0000-4000-8000-000000000007','M',9,17,'FR_50',31000);
    `);
    for (const entry of journal.entries.slice(revisionMigrationIndex)) await applyMigration(entry);
  }

  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...(production ? ["start"] : ["dev", "--webpack"]), "-p", "5100", "-H", "127.0.0.1"], { env, stdio: "inherit" });
  const baseUrl = "http://127.0.0.1:5100";
  let ready = false;
  for (let attempt = 0; attempt < 90; attempt++) {
    if (app.exitCode !== null) throw new Error("App exited before becoming ready");
    try { await fetch(`${baseUrl}/api/search`, { method: "POST", body: "{}" }); ready = true; break; } catch { /* waiting for server */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.ok(ready, "App must start");
  if (preview) {
    const response = await fetch(`${baseUrl}/api/search`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gender: "M", course: "ANY", targetAges: [9, 11, 12, 13, 14, 15, 16, 17] }),
    });
    assert.equal(response.status, 200, "Seeded application search must succeed");
    const result = await response.json();
    assert.ok(Object.values(result.results).flat().length > 0, "Seeded search must return official standards");
    console.log("Seeded application search passed.");
    console.log(`Preview with isolated database: ${baseUrl}`);
    await once(app, "exit");
  } else if (snapshot) {
    await verifyPublicSnapshot(baseUrl, snapshot, baseline);
  } else {
    async function search(overrides = {}) {
      const response = await fetch(`${baseUrl}/api/search`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gender: "M", course: "ANY", targetAges: [11, 12], ...overrides }),
      });
      return { status: response.status, body: await response.json() };
    }
    const current = await search();
    assert.equal(current.status, 200);
    const schedule = current.body.monitorHealth;
    const due = Date.now() >= Date.parse(schedule.deadlineAt);
    assert.equal(schedule.status, due ? "missed" : "scheduled");
    const weeklyHealthUrl = `${baseUrl}/api/monitor/weekly/health`;
    const weeklyHealth = await fetch(weeklyHealthUrl);
    assert.equal(weeklyHealth.status, due ? 503 : 200);
    assert.equal(weeklyHealth.headers.get("cache-control"), "no-store");
    const weeklyReceipt = await weeklyHealth.json();
    assert.equal(weeklyReceipt.week, schedule.weekKey);
    assert.equal(weeklyReceipt.scheduledAt, `${schedule.weekKey}T00:00:00.000Z`);
    assert.equal(weeklyReceipt.deadlineAt, `${schedule.weekKey}T01:00:00.000Z`);
    const all = Object.values(current.body.results).flat();
    assert.equal(all.length, 5);
    const scm = all.find((meet) => meet.meet_name === "大会A" && meet.meet_course === "SCM");
    assert.equal(scm.meet_season, 2025);
    assert.deepEqual(scm.items.map((item) => item.time), ["00:29.00", "00:29.00"]);
    assert.deepEqual(scm.official_rows, [{
      event_code: "FR_50", age_min: 11, age_max: 12, grade_min: null, grade_max: null, region: null, time: "00:29.00",
    }]);
    assert.ok(all.some((meet) => meet.meet_name === "大会C" && meet.meet_season === 2023));
    for (const meet of all) {
      assert.equal("meet_date" in meet, false);
      assert.equal("meet_date_end" in meet, false);
      assert.equal("meet_metadata" in meet, false);
    }
    const short = await search({ course: "SCM" });
    assert.equal(Object.values(short.body.results).flat().length, 4);
    assert.ok(Object.values(short.body.results).flat().every((meet) => meet.meet_course !== "LCM"));
    const removedAge = await search({ targetAges: [9, 17] });
    assert.ok(!removedAge.body.results.national.some((meet) => meet.meet_name === "大会A" && meet.meet_course === "SCM"));
    const removedGender = await search({ gender: "F" });
    assert.equal(Object.values(removedGender.body.results).flat().length, 0);
    assert.equal((await search({ prefecture: "22" })).body.results.kagoshima.length, 0);
    assert.equal((await search({ prefecture: null })).body.results.kagoshima.length, 0);
    assert.equal((await search({ prefecture: "46" })).body.results.kagoshima.length, 1);
    const historical = await search({ season: 2024 });
    assert.equal(historical.body.results.national.find((meet) => meet.meet_course === "SCM").items[0].time, "00:30.00");
    for (const input of [{ targetAges: [] }, { targetAges: [8] }, { gender: "X" }, { course: "BAD" }, { prefecture: "00" }, { grade: 7 }]) {
      assert.equal((await search(input)).status, 400);
    }

    const client = new pg.Pool({ connectionString: env.DATABASE_URL });
    try {
      const revisions = createStandardRevisionService(client);
      const stage = {
        actor: "test", reason: "confirmed source fixture", origin: "manual",
        edition: { level: "kyushu", season: 2026, name: "東海の大会", district: "tokai" },
        expectedVersion: 0,
        members: [{ course: "SCM", metadata: { standardTerms: {
          tie: "not_allowed", qualificationYear: 2026, eligibility: "fixture eligibility",
          sourceUrl: "https://example.org/requirements.pdf",
        } } }],
        evidence: [{ title: "Fixture official standards", url: "https://example.org/standards.pdf", observedAt: "2026-12-01T01:00:00.000Z" }],
        rows: [
          { course: "SCM", region: "22-in", gender: "M", ageMin: 11, ageMax: 11, gradeMin: 5, gradeMax: 5, eventCode: "FR_50", timeMs: 30100 },
          { course: "SCM", region: "22-out", gender: "M", ageMin: 11, ageMax: 11, gradeMin: 5, gradeMax: 5, eventCode: "FR_50", timeMs: 27500 },
          { course: "SCM", gender: "M", ageMin: 11, ageMax: 11, gradeMin: 5, gradeMax: 5, eventCode: "FR_50", timeMs: 35000 },
          { course: "SCM", region: "22-out", gender: "M", ageMin: 11, ageMax: 11, eventCode: "BK_50", timeMs: 41200 },
          { course: "SCM", gender: "M", ageMin: 11, ageMax: 11, eventCode: "FR_100", timeMs: 62000 },
        ],
      };
      const draft = await revisions.stageStandardRevision(stage);
      const editionId = draft.editionId;
      const initial = await revisions.publishStandardRevision({ editionId, revisionId: draft.id, expectedVersion: 0, actor: "test", reason: "publish fixture" });
      const readTokai = async (prefecture, grade) => {
        const result = await search({ targetAges: [11], prefecture, grade });
        assert.equal(result.status, 200);
        return result.body.results.kyushu.find(({ meet_name }) => meet_name === stage.edition.name);
      };
      const row = (meet, event) => meet?.items.find(({ event_code }) => event_code === event);
      const official = (meet, event) => meet?.official_rows.filter(({ event_code }) => event_code === event);
      const local = await readTokai("22", 5);
      assert.equal(row(local, "FR_50").time, "00:30.10");
      assert.deepEqual(official(local, "FR_50").map(({ region, time }) => [region, time]), [["22-in", "00:30.10"]]);
      assert.equal(row(local, "BK_50"), undefined, "An empty entry stays empty; the outside table does not apply");
      assert.equal(local.confirmed_at, null, "A source download is not an inspection");
      assert.equal(local.evidence[0].url, "https://example.org/standards.pdf");
      assert.equal(local.evidence[0].observedAt, "2026-12-01T01:00:00.000Z");
      assert.deepEqual(local.terms, { tie: "not_allowed", qualificationYear: 2026, eligibility: "fixture eligibility", sourceUrl: "https://example.org/requirements.pdf" });
      await client.query(`
        INSERT INTO standard_monitor_checks (source_id, requested_by, status, edition_id, successful_fetch, finished_at)
        VALUES ('fixture-tokai', 'test', 'validated', $1, true, '2026-12-02T10:00:00Z'),
          ('fixture-tokai', 'test', 'failed', NULL, false, '2026-12-03T11:00:00Z')
      `, [editionId]);
      assert.deepEqual((await readTokai("22", 5)).monitoring, {
        last_success_at: "2026-12-02T10:00:00.000Z", unavailable: true,
      });
      await client.query(`INSERT INTO standard_monitor_runs (started_at, finished_at, success)
        VALUES (now(), now(), true)`);
      assert.equal((await search()).body.monitorHealth.status, schedule.status, "Legacy runs cannot satisfy weekly health");
      await client.query(`
        INSERT INTO standard_weekly_runs (mode,run_id,run_attempt,week_key,status,observation_only,report_hash,finished_at)
        VALUES ('trial','101',1,$1,'complete',true,$2,now())
      `, [schedule.weekKey, "a".repeat(64)]);
      assert.equal((await search()).body.monitorHealth.status, schedule.status, "Trial runs cannot satisfy production health");
      await client.query(`
        INSERT INTO standard_weekly_runs (mode,run_id,run_attempt,week_key,status,observation_only,report_hash,finished_at)
        VALUES ('production','102',1,$1,'complete',true,$2,now())
      `, [schedule.weekKey, "a".repeat(64)]);
      const healthy = await fetch(weeklyHealthUrl);
      assert.equal(healthy.status, 200);
      assert.equal((await healthy.json()).status, "ok");
      await client.query("ALTER TABLE standard_weekly_runs RENAME TO weekly_unavailable_fixture");
      try {
        assert.equal((await fetch(weeklyHealthUrl)).status, 503);
        const degraded = await search();
        assert.equal(degraded.status, 200, "Published search still works when weekly health storage is unavailable");
        assert.equal(degraded.body.monitorHealth.status, "unavailable");
        assert.ok(degraded.body.results.national.length);
      } finally {
        await client.query("ALTER TABLE weekly_unavailable_fixture RENAME TO standard_weekly_runs");
      }
      assert.equal(row(await readTokai("23", 5), "FR_50").time, "00:27.50");
      assert.equal(row(await readTokai("22", null), "FR_50").status, "review");
      assert.equal(row(await readTokai("22", 6), "FR_50"), undefined);
      assert.equal(row(await readTokai(null, 5), "FR_50").time, null);
      assert.deepEqual(official(await readTokai(null, 5), "FR_50").map(({ region, time, status }) => [region, time, status]), [
        [null, "00:35.00", "review"], ["22-in", "00:30.10", "review"], ["22-out", "00:27.50", "review"],
      ]);
      assert.equal(await readTokai("46", 5), undefined);

      const open = await revisions.stageStandardRevision({
        ...stage, edition: { level: "national", season: 2026, name: "公開全国オープン" },
        rows: [
          { course: "SCM", region: "district:chugoku", gender: "M", ageMin: 11, ageMax: 11, eventCode: "FR_50", timeMs: 31100 },
          { course: "SCM", region: "district:chugoku-out", gender: "M", ageMin: 11, ageMax: 11, eventCode: "FR_50", timeMs: 28900 },
          { course: "SCM", region: "district:chugoku-out", gender: "M", ageMin: 11, ageMax: 11, eventCode: "BK_50", timeMs: 39600 },
          { course: "SCM", gender: "M", ageMin: 17, ageMax: 18, eventCode: "FR_100", timeMs: 61000 },
          { course: "SCM", gender: "M", ageMin: 17, ageMax: 99, eventCode: "FR_200", timeMs: 132000 },
        ],
      });
      await revisions.publishStandardRevision({
        editionId: open.editionId, revisionId: open.id, expectedVersion: 0, actor: "test", reason: "publish national open",
      });
      const readOpen = async (prefecture) => (await search({ targetAges: [11], prefecture }))
        .body.results.national.find(({ meet_name }) => meet_name === "公開全国オープン");
      assert.equal(row(await readOpen("34"), "FR_50").time, "00:31.10");
      assert.equal(row(await readOpen("34"), "BK_50"), undefined);
      assert.equal(row(await readOpen("46"), "FR_50").time, "00:28.90");
      assert.equal(row(await readOpen(null), "FR_50").status, "review");
      const over17 = (await search({ targetAges: [17], prefecture: "46" })).body.results.national
        .find(({ meet_name }) => meet_name === "公開全国オープン");
      assert.equal(row(over17, "FR_100").time, null);
      assert.equal(row(over17, "FR_100").age_range, "17〜18歳");
      assert.equal(row(over17, "FR_200").time, "02:12.00");
      assert.deepEqual(official(over17, "FR_100").map(({ age_min, age_max, time, status }) => [age_min, age_max, time, status]), [
        [17, 18, "01:01.00", "review"],
      ]);
      assert.deepEqual(official(over17, "FR_200").map(({ age_min, age_max, time }) => [age_min, age_max, time]), [
        [17, 120, "02:12.00"],
      ]);

      const scope = { gender: "M", ageMin: 0, ageMax: 120, gradeMin: null, gradeMax: null, region: null, eventCode: "FR_50" };
      const annotated = await revisions.stageStandardRevision({
        ...stage,
        edition: { level: "national", season: 2026, name: "公式区分テスト" },
        members: [{ course: "SCM", metadata: { officialClasses: [
          { ...scope, label: "CS", note: "対象年齢の記載なし", timeMs: 23120, qualificationReview: true, reference: "scope_unknown" },
          { ...scope, ageMin: 10, ageMax: 11, eventCode: "BK_50", label: "10〜11歳", note: "原本表記。適用要確認", timeMs: 34920,
            qualificationReview: true, reference: "printed" },
          { ...scope, eventCode: "BR_50", label: "オープン", note: "添付注記" },
        ] } }],
        rows: [
          { ...scope, course: "SCM", timeMs: 27500, gradeMin: 7, gradeMax: 9 },
          { ...scope, course: "SCM", timeMs: 25900, gradeMin: 10, gradeMax: 12 },
          { ...scope, course: "SCM", eventCode: "BR_50", timeMs: 30120 },
          { ...scope, course: "SCM", eventCode: "FL_50", region: "46", timeMs: 27510 },
          { ...scope, course: "SCM", eventCode: "FL_50", region: "kagoshima-in", timeMs: 27810 },
        ],
      });
      const result = await revisions.publishStandardRevision({
        editionId: annotated.editionId, revisionId: annotated.id, expectedVersion: 0, actor: "test", reason: "publish official classes",
      });
      const readAnnotated = async (targetAges = [11], grade = null) => (await search({ targetAges, prefecture: "46", grade }))
        .body.results.national.find(({ meet_name }) => meet_name === "公式区分テスト");
      const byClass = await readAnnotated();
      assert.equal(row(byClass, "FR_50").time, null, "An unselected grade still blocks a legacy threshold");
      assert.equal(row(byClass, "BK_50"), undefined, "Printed-only values do not enter legacy items");
      assert.deepEqual(official(byClass, "FR_50").map(({ age_min, age_max, grade_min, grade_max, time, status, qualification, reference }) =>
        [age_min, age_max, grade_min, grade_max, time, status, qualification, reference]), [
        [0, 120, null, null, "00:23.12", undefined, "review", "scope_unknown"],
        [0, 120, 7, 9, "00:27.50", "review", undefined, undefined],
        [0, 120, 10, 12, "00:25.90", "review", undefined, undefined],
      ]);
      assert.equal(official(byClass, "BK_50")[0].reference, "printed");
      assert.equal(official(byClass, "BR_50")[0].source_note, "添付注記");
      assert.equal(row(byClass, "FL_50").time, null);
      assert.deepEqual(official(byClass, "FL_50").map(({ time, status }) => [time, status]), [[null, "review"]],
        "Conflicting equivalent scopes cannot expose a threshold");
      assert.equal(official(await readAnnotated([12]), "BK_50").length, 0);
      const school = await readAnnotated([11], 7);
      assert.equal(row(school, "FR_50").time, "00:27.50", "Grade-only rules do not infer age from the grade");
      assert.equal(official(school, "FR_50").length, 2);
      const metadataEndpoint = `${baseUrl}/api/meets?level=national&season=2026`;
      const metadataMeet = async () => (await (await fetch(metadataEndpoint)).json()).meets
        .find(({ name }) => name === "公式区分テスト");
      assert.equal("officialClasses" in (await metadataMeet()).metadata, false);
      await revisions.holdStandardEdition({
        editionId: annotated.editionId, expectedVersion: result.version, actor: "test", reason: "hold official scope",
        held: true, holdScopes: [{ ...scope, course: "ANY", gradeMin: 7, gradeMax: 9 }],
      });
      const heldClass = await readAnnotated([11], 7);
      assert.ok(official(heldClass, "FR_50").every(({ time, status, class_label }) => time === null && status === "held" && class_label === undefined));
      assert.equal(official(await readAnnotated([11], 10), "FR_50").find(({ grade_min }) => grade_min === 10).time, "00:25.90");
      assert.equal("officialClasses" in (await metadataMeet()).metadata, false);

      const legacy = await revisions.stageStandardRevision({
        ...stage, edition: { level: "national", season: 2026, name: "ジャパンオープン" },
        members: [{ course: "SCM" }],
        rows: [
          { ...scope, course: "SCM", timeMs: 23500 },
          { ...scope, course: "SCM", eventCode: "BK_100", timeMs: 62900 },
        ],
      });
      const legacyState = await revisions.publishStandardRevision({
        editionId: legacy.editionId, revisionId: legacy.id, expectedVersion: 0, actor: "test", reason: "bootstrap legacy alias",
      });
      await client.query("UPDATE standard_revisions SET origin = 'legacy' WHERE id = $1", [legacy.id]);
      const richer = await revisions.stageStandardRevision({
        ...stage,
        edition: { level: "national", season: 2026, name: "ジャパンオープン", venue: "公式会場", round: "正式版" },
        members: [{ course: "SCM", metadata: { standardTerms: { round: "正式版" } } }],
        rows: [{ ...scope, course: "SCM", ageMin: 11, ageMax: 12, timeMs: 25900 }],
      });
      const richerState = await revisions.publishStandardRevision({
        editionId: richer.editionId, revisionId: richer.id, expectedVersion: 0, actor: "test", reason: "publish richer edition", attested: true,
      });
      const japanOpen = async (input) => (await search(input)).body.results.national.filter(({ meet_name }) => meet_name === "ジャパンオープン");
      const verifiedJapanOpen = await japanOpen();
      assert.deepEqual(verifiedJapanOpen.map(({ edition_id }) => edition_id), [richer.editionId]);
      assert.equal(official(verifiedJapanOpen[0], "BK_100").length, 0, "Removed events never come back from a legacy identity");
      assert.deepEqual(await japanOpen({ targetAges: [15] }), [], "A removed age never comes back from a legacy identity");
      const heldRicher = await revisions.holdStandardEdition({
        editionId: richer.editionId, expectedVersion: richerState.version, actor: "test", reason: "hold richer edition", held: true,
      });
      const heldJapanOpen = await japanOpen({ season: 2026 });
      assert.deepEqual(heldJapanOpen.map(({ edition_id, status }) => [edition_id, status]), [[richer.editionId, "held"]]);
      assert.ok(official(heldJapanOpen[0], "FR_50").every(({ time, status }) => time === null && status === "held"));
      await revisions.holdStandardEdition({
        editionId: richer.editionId, expectedVersion: heldRicher.version, actor: "test", reason: "release verified hold", held: false,
      });
      const heldLegacy = await revisions.holdStandardEdition({
        editionId: legacy.editionId, expectedVersion: legacyState.version, actor: "test", reason: "hold legacy alias scope", held: true,
        holdScopes: [{ ...scope, course: "SCM", ageMin: 11, ageMax: 11 }],
      });
      const [partialAlias] = await japanOpen({ targetAges: [11] });
      assert.equal(partialAlias.edition_id, richer.editionId);
      assert.equal(row(partialAlias, "FR_50").status, "held");
      assert.ok(official(partialAlias, "FR_50").every(({ time, status }) => time === null && status === "held"));
      assert.equal(official((await japanOpen({ targetAges: [12] }))[0], "FR_50")[0].time, "00:25.90");

      const alternate = await revisions.stageStandardRevision({
        ...stage,
        edition: { level: "national", season: 2026, name: "ジャパンオープン", venue: "第2会場", round: "第2回" },
        members: [{ course: "SCM", metadata: { standardTerms: { round: "第2回" } } }],
        rows: [
          { ...scope, course: "SCM", ageMin: 11, ageMax: 12, timeMs: 26100 },
          { ...scope, course: "SCM", eventCode: "BR_50", timeMs: 30000 },
        ],
      });
      await revisions.publishStandardRevision({
        editionId: alternate.editionId, revisionId: alternate.id, expectedVersion: 0, actor: "test", reason: "publish alternate round", attested: true,
      });
      const ambiguousAliases = await japanOpen({ targetAges: [11] });
      assert.deepEqual(new Set(ambiguousAliases.map(({ edition_id }) => edition_id)), new Set([richer.editionId, alternate.editionId]));
      for (const meet of ambiguousAliases) {
        assert.equal(row(meet, "FR_50").status, "held", "A scoped legacy hold applies to each plausible counterpart");
        assert.ok(official(meet, "FR_50").every(({ time, status }) => time === null && status === "held"));
      }
      assert.equal(official(ambiguousAliases.find(({ edition_id }) => edition_id === alternate.editionId), "BR_50")[0].time, "00:30.00");
      assert.deepEqual(new Set((await japanOpen({ targetAges: [12] })).map((meet) => official(meet, "FR_50")[0].time)),
        new Set(["00:25.90", "00:26.10"]));

      await revisions.holdStandardEdition({
        editionId: legacy.editionId, expectedVersion: heldLegacy.version, actor: "test", reason: "hold entire legacy alias", held: true,
      });
      const wholeAliases = await japanOpen({ targetAges: [12] });
      assert.equal(wholeAliases.length, 2);
      assert.ok(wholeAliases.every(({ status }) => status === "held"), "A whole hold applies to each plausible counterpart");

      async function assertDisambiguatedAlias() {
        const byEdition = new Map((await japanOpen({ targetAges: [12] })).map((meet) => [meet.edition_id, meet]));
        assert.equal(byEdition.size, 2);
        assert.equal(byEdition.get(richer.editionId).status, "held");
        assert.equal(official(byEdition.get(alternate.editionId), "FR_50")[0].time, "00:26.10");
      }
      // Represent an old catalog with an explicit venue or round, which the migration stores separately.
      await client.query("UPDATE standard_editions SET venue = '公式会場' WHERE id = $1", [legacy.editionId]);
      await assertDisambiguatedAlias();
      await client.query("UPDATE standard_editions SET venue = NULL WHERE id = $1", [legacy.editionId]);
      await client.query(`UPDATE standard_revisions
        SET members = jsonb_set(members, '{0,metadata}', '{"standardTerms":{"round":"正式版"}}') WHERE id = $1`, [legacy.id]);
      await assertDisambiguatedAlias();

      const nextJapanOpen = await revisions.stageStandardRevision({
        ...stage,
        edition: { level: "national", season: 2027, name: "ジャパンオープン" },
        members: [{ course: "SCM" }],
        rows: [{ ...scope, course: "SCM", timeMs: 25130 }],
      });
      await revisions.publishStandardRevision({
        editionId: nextJapanOpen.editionId, revisionId: nextJapanOpen.id, expectedVersion: 0, actor: "test", reason: "publish next season",
      });
      const [nextOpen] = await japanOpen();
      assert.equal(nextOpen.edition_id, nextJapanOpen.editionId);
      assert.equal(official(nextOpen, "FR_50")[0].time, "00:25.13", "A different season does not inherit an alias hold");

      for (const round of ["第1回", "第2回"]) {
        const edition = await revisions.stageStandardRevision({
          ...stage,
          edition: { level: "national", season: 2026, name: "同名同会場の大会", venue: "市民プール", round },
          members: ["SCM", "LCM"].map((course) => ({ course, metadata: { standardTerms: { round } } })),
          rows: ["SCM", "LCM"].map((course) => ({
            course, gender: "M", ageMin: 11, ageMax: 11, eventCode: "FR_50", timeMs: 30000,
          })),
        });
        await revisions.publishStandardRevision({
          editionId: edition.editionId, revisionId: edition.id, expectedVersion: 0, actor: "test", reason: "publish round",
        });
      }
      const rounds = (await search()).body.results.national.filter(({ meet_name }) => meet_name === "同名同会場の大会");
      assert.equal(rounds.length, 4);
      const firstRound = rounds.filter(({ meet_round }) => meet_round === "第1回");
      assert.equal(new Set(firstRound.map(({ edition_id }) => edition_id)).size, 1);
      assert.deepEqual(new Set(firstRound.map(({ meet_course }) => meet_course)), new Set(["SCM", "LCM"]));
      assert.equal(new Set(rounds.map(({ edition_id }) => edition_id)).size, 2);

      const adminRoute = `${baseUrl}/api/admin/monitor`;
      assert.equal((await fetch(adminRoute)).status, 401);
      const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie").split(";")[0];
      assert.equal((await fetch(`${baseUrl}/api/monitor/weekly`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}",
      })).status, 401, "An admin browser session does not authorize the weekly machine endpoint");
      const blockedImport = await fetch(`${baseUrl}/api/admin/import`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.org", Cookie: cookie },
        body: "{}",
      });
      assert.equal(blockedImport.status, 403);
      const notificationRetry = await fetch(adminRoute, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, Origin: baseUrl },
        body: JSON.stringify({ action: "retry_notifications" }),
      });
      assert.equal(notificationRetry.status, 200);
      assert.equal((await notificationRetry.json()).status, "disabled");
      const edit = await revisions.stageStandardRevision({
        ...stage, edition: undefined, editionId, expectedVersion: initial.version,
        rows: stage.rows.map((item, index) => index === 0 ? { ...item, timeMs: 29400 } : item),
      });
      const action = async (input, origin = baseUrl) => fetch(adminRoute, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify({ editionId, revisionId: edit.id, reason: "fixture verification", ...input }),
      });
      const hold = { action: "hold", held: true, expectedVersion: initial.version };
      assert.equal((await action(hold, "https://example.org")).status, 403);
      const holdResponse = await action(hold);
      assert.equal(holdResponse.status, 200, await holdResponse.clone().text());
      const held = await holdResponse.json();
      const affected = await readTokai("22", 5);
      assert.deepEqual(row(affected, "FR_50"), { event_code: "FR_50", age: 11, time: null, status: "held" });
      assert.ok(official(affected, "FR_50").every(({ time, status }) => time === null && status === "held"));
      assert.equal(row(affected, "FR_100").time, "01:02.00", "Other events stay visible");
      assert.equal(row(await readTokai("23", 5), "FR_50").time, "00:27.50", "The outside table stays visible");
      assert.equal(official(await readTokai("23", 5), "FR_50")[0].time, "00:27.50");
      assert.equal((await action({ action: "publish", expectedVersion: held.version })).status, 400);
      const approved = await action({ action: "publish", confirmed: true, expectedVersion: held.version });
      assert.equal(approved.status, 200, await approved.clone().text());
      const published = await approved.json();
      assert.equal(published.held, true, "An approval does not implicitly lift a hold");
      assert.equal(row(await readTokai("22", 5), "FR_50").time, null);
      const release = await action({ action: "hold", held: false, confirmed: true, expectedVersion: published.version });
      assert.equal(release.status, 200, await release.clone().text());
      const released = await release.json();
      const reviewed = await readTokai("22", 5);
      assert.equal(row(reviewed, "FR_50").time, "00:29.40");
      assert.ok(reviewed.confirmed_at);
      assert.notEqual(reviewed.confirmed_at, reviewed.evidence[0].observedAt, "Manual attestation is distinct from download time");
      const detail = await fetch(`${adminRoute}?${new URLSearchParams({ editionId, revisionId: draft.id })}`, { headers: { Cookie: cookie } });
      assert.equal(detail.status, 200);
      assert.equal((await detail.json()).revision.diff.changed[0].after.timeMs, 30100);
      const restored = await action({ action: "rollback", revisionId: draft.id, confirmed: true, expectedVersion: released.version });
      assert.equal(restored.status, 200);
      assert.equal(row(await readTokai("22", 5), "FR_50").time, "00:30.10");
      const restoredState = await restored.json();
      const selectedRow = draft.rows.find(({ eventCode, region }) => eventCode === "FR_50" && region === "22-out");
      const selectedHold = await action({ action: "hold", revisionId: undefined, held: true, rowIds: [selectedRow.id], expectedVersion: restoredState.version });
      assert.equal(selectedHold.status, 200, await selectedHold.clone().text());
      assert.equal(row(await readTokai("22", 5), "FR_50").time, "00:30.10");
      assert.equal(row(await readTokai("23", 5), "FR_50").status, "held");
      const alert = await client.query(`
        INSERT INTO standard_monitor_alerts (source_id, code, fingerprint, message)
        VALUES ('fixture-tokai', 'fetch_failed', 'fixture-alert', 'fixture notice') RETURNING id
      `);
      const alertId = alert.rows[0].id;
      const acknowledge = await fetch(`${adminRoute}/alerts/${alertId}/acknowledge`, {
        method: "POST", headers: { Cookie: cookie, Origin: baseUrl },
      });
      assert.equal(acknowledge.status, 200, await acknowledge.clone().text());
      assert.equal(row(await readTokai("23", 5), "FR_50").status, "held", "Acknowledgement does not modify the published edition or hold");
      const currentAlerts = await fetch(adminRoute, { headers: { Cookie: cookie } });
      assert.equal((await currentAlerts.json()).alerts.some(({ id }) => id === alertId), false);
      const selectedState = await selectedHold.json();
      const commonRow = draft.rows.find(({ eventCode, region }) => eventCode === "FR_50" && region === null);
      const commonHold = await action({ action: "hold", revisionId: undefined, held: true, rowIds: [commonRow.id], expectedVersion: selectedState.version });
      assert.equal(commonHold.status, 200);
      const commonState = await commonHold.json();
      const rollbackUnderHold = await action({ action: "rollback", revisionId: edit.id, confirmed: true, expectedVersion: commonState.version });
      assert.equal(rollbackUnderHold.status, 200);
      assert.equal(row(await readTokai("22", 5), "FR_50").status, "held", "A common hold applies even when the restored edition has a more specific local standard");
      assert.equal(row(await readTokai("23", 5), "FR_100").time, "01:02.00");
      const recheck = await action({ action: "check", sourceId: "invalid-test-target" });
      assert.equal(recheck.status, 404);
    } finally {
      await client.end();
    }

    console.log("Search integration passed: historical and latest editions, course, district, prefecture and grade, sources, authenticated approval and a selective hold.");
  }
} finally {
  await close();
}
