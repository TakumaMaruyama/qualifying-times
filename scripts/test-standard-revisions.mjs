import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { createStandardRevisionService } from "../src/lib/standard-revision-store.mjs";

const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
const db = await PGlite.create();

async function migrate(entries) {
  for (const entry of entries) {
    await db.exec(readFileSync(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  }
}

const api = createStandardRevisionService({
  query: (sql, args) => db.query(sql, args),
  connect: async () => ({ query: (sql, args) => db.query(sql, args), release() {} }),
});

const name = "移行方式検証大会";
const action = { actor: "test", reason: "fixture" };
const observation = "2026-08-01T00:00:00Z";
const scope = { course: "SCM", gender: "M", ageMin: 9, ageMax: 17, gradeMin: null, gradeMax: null, region: null, eventCode: "FR_50" };
const evidence = (body, suffix = "table") => ({
  title: suffix, url: `https://example.org/${suffix}`, observedAt: observation,
  sha256: createHash("sha256").update(body).digest("hex"), bodyBase64: Buffer.from(body).toString("base64"),
  verification: { passed: true, courses: ["SCM", "LCM"], season: 2026 },
});

try {
  await migrate(journal.entries.filter((e) => e.idx < 7));
  await db.exec(`
    INSERT INTO sources (id, title, url, pages_json) VALUES
      ('10000000-0000-4000-8000-000000000000', '公式記録', 'https://example.org/legacy', '[3]');
    INSERT INTO meets (id, level, season, course, name, metadata_json) VALUES
      ('10000000-0000-4000-8000-000000000001','national',2026,'SCM','${name}','{"venue":"甲会場","legacy":true}'),
      ('10000000-0000-4000-8000-000000000002','national',2026,'LCM','${name}','{"venue":"甲会場"}'),
      ('10000000-0000-4000-8000-000000000003','national',2026,'ANY','${name}','{"venue":"乙会場"}'),
      ('10000000-0000-4000-8000-000000000004','national',2025,'ANY','${name}','{"venue":"甲会場"}'),
      ('10000000-0000-4000-8000-000000000005','kyushu',2026,'ANY','別の大会',NULL);
    INSERT INTO standards (id, meet_id, gender, age_min, age_max, event_code, time_ms, source_id) VALUES
      ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','M',9,17,'FR_50',30000,'10000000-0000-4000-8000-000000000000'),
      ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','M',9,17,'FR_50',31000,'10000000-0000-4000-8000-000000000000'),
      ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','M',9,17,'FR_50',32000,'10000000-0000-4000-8000-000000000000'),
      ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000004','M',9,17,'FR_50',33000,NULL),
      ('20000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000005','M',9,17,'FR_50',34001,NULL);
  `);
  const before = (await db.query("SELECT id,meet_id,time_ms,source_id FROM standards ORDER BY id")).rows;
  await migrate(journal.entries.filter((e) => e.idx >= 7));
  assert.deepEqual((await db.query("SELECT id,meet_id,time_ms,source_id FROM published_standards ORDER BY id")).rows, before);
  assert.equal((await api.listStandardEditions()).length, 4);
  await assert.rejects(() => api.findStandardEdition({ level: "national", season: 2026, name }), { code: "ambiguous" });

  let state = await api.findStandardEdition({ level: "national", season: 2026, name, courses: ["SCM", "LCM"] });
  assert.equal(state.venue, "甲会場");
  const editionId = state.id;
  const firstRevisionId = state.activeRevisionId;
  const baseline = await api.getStandardRevision(editionId, firstRevisionId);
  assert.equal(baseline.evidence[0].title, "公式記録");
  assert.deepEqual(baseline.evidence[0].pages, [3]);
  assert.equal(baseline.evidence[0].confirmedOn, null, "An unrelated legacy record must not borrow a catalog confirmation date");
  assert.equal(baseline.members.find((m) => m.course === "SCM").metadata.legacy, true);

  const live = async () => (await db.query(`
    SELECT m.course, s.time_ms AS time, m.edition_version AS version
    FROM published_meets m JOIN published_standards s ON s.meet_id=m.id AND s.revision_id=m.revision_id
    WHERE m.edition_id=$1 ORDER BY m.course::text
  `, [editionId])).rows;
  const rows = (scm) => [{ ...scope, timeMs: scm }, { ...scope, course: "LCM", timeMs: 31000 }];
  const suppliedAnnouncement = evidence("same announcement", "announcement");
  const staging = (overrides = {}) => api.stageStandardRevision({
    ...action, editionId, expectedVersion: state.version, origin: "monitor",
    rows: rows(30010), evidence: [evidence("first correction"), suppliedAnnouncement], ...overrides,
  });
  const publish = (revisionId, overrides = {}) => api.publishStandardRevision({
    ...action, editionId, revisionId, expectedVersion: state.version, mode: "automatic", ...overrides,
  });

  await assert.rejects(() => staging({ rows: rows(30001) }), { code: "invalid" });
  await assert.rejects(() => staging({
    evidence: [{ ...evidence("correct proof"), bodyBase64: Buffer.from("wrong proof").toString("base64") }],
  }), { code: "invalid" });
  const staged = await staging();
  assert.equal((await staging()).id, staged.id);
  assert.equal(staged.diff.changed.length, 1);
  assert.equal(staged.diff.changed[0].after.timeMs - staged.diff.changed[0].before.timeMs, 10);
  assert.deepEqual((await live()).map((row) => row.time), [31000, 30000]);

  const stale = await staging({ rows: rows(30020), evidence: [evidence("other candidate")] });
  state = await publish(staged.id);
  assert.deepEqual((await live()).map((row) => row.time), [31000, 30010]);
  await assert.rejects(() => publish(stale.id), { code: "conflict" });
  await assert.rejects(() => publish(stale.id, { expectedVersion: state.version - 1 }), { code: "conflict" });

  const protectedPublic = (await db.query("SELECT evidence FROM published_meets WHERE edition_id=$1 LIMIT 1", [editionId])).rows[0];
  assert.equal(protectedPublic.evidence[0].bodyBase64, undefined);
  assert.equal((await api.getStandardRevision(editionId, staged.id)).evidence[0].bodyBase64, evidence("first correction").bodyBase64);
  assert.equal((await api.listStandardRevisions(editionId))[0].evidence[0].bodyBase64, undefined);

  const second = await staging({ rows: rows(30020), evidence: [evidence("second correction"), suppliedAnnouncement] });
  assert.equal(second.diff.changed[0].after.timeMs - second.diff.changed[0].before.timeMs, 10);
  state = await publish(second.id);
  assert.deepEqual((await live()).map((row) => row.time), [31000, 30020]);

  const future = await staging({ rows: rows(30030), evidence: [evidence("future table")], effectiveOn: "2999-04-01" });
  await assert.rejects(() => publish(future.id), { code: "not_effective" });
  assert.deepEqual((await live()).map((row) => row.time), [31000, 30020]);

  const ruleOnly = await staging({ rows: rows(30020), evidence: [evidence("conditions only")],
    members: [{ course: "SCM", metadata: { standardTerms: { tie: "not_allowed", qualificationYear: 2024 } } }] });
  assert.equal(ruleOnly.diff.changed.length, 0);
  assert.equal(ruleOnly.diff.termsChanged[0].after.qualificationYear, 2024);

  state = await api.holdStandardEdition({ ...action, editionId, expectedVersion: state.version, held: true, holdScopes: [scope] });
  assert.deepEqual((await live()).map((row) => row.time), [31000, null]);
  await assert.rejects(() => publish(ruleOnly.id), { code: "conflict" });
  state = await publish(ruleOnly.id, { mode: "manual" });
  assert.deepEqual((await live()).map((row) => row.time), [31000, null]);

  state = await api.withdrawStandardRevision({ ...action, editionId, revisionId: ruleOnly.id, expectedVersion: state.version });
  assert.equal(state.activeRevisionId, second.id);
  await assert.rejects(() => staging({ rows: rows(30040), evidence: [evidence("conditions only")] }), { code: "withdrawn" });
  await assert.rejects(() => api.rollbackStandardRevision({ ...action, editionId, revisionId: ruleOnly.id, expectedVersion: state.version }), { code: "conflict" });
  state = await api.rollbackStandardRevision({ ...action, editionId, revisionId: firstRevisionId, expectedVersion: state.version });
  assert.deepEqual((await live()).map((row) => row.time), [31000, null]);
  await assert.rejects(() => staging({ rows: rows(30020), evidence: [evidence("old table other copy")] }), { code: "already_seen" });
  state = await api.holdStandardEdition({ ...action, editionId, expectedVersion: state.version, held: true });
  assert.deepEqual((await live()).map((row) => row.time), [null, null]);
  state = await api.holdStandardEdition({ ...action, editionId, expectedVersion: state.version, held: false });
  assert.deepEqual((await live()).map((row) => row.time), [31000, 30000]);
  await assert.rejects(() => staging({
    members: [
      { course: "SCM", metadata: { standardTerms: { round: "第49回" } } },
      { course: "LCM", metadata: { standardTerms: { round: "第50回" } } },
    ],
  }), { code: "invalid" });

  const meet = { level: "national", season: 2026, name: "保留と公式資料の確認用" };
  const context = { ...action, origin: "manual" };
  const fifty = { ...scope, timeMs: 29000 };
  const hundred = { ...scope, eventCode: "FR_100", timeMs: 62000 };
  const manualSource = {
    title: "公式資料参照先", url: "https://example.org/ref", recordedAt: "2026-11-02T01:23:45Z",
  };
  const start = await api.stageStandardRevision({
    ...context, edition: meet, expectedVersion: 0, rows: [fifty, hundred],
    evidence: [manualSource],
    members: [
      { course: "SCM", metadata: { standardTerms: { round: "第51回", tie: "allowed" } } },
      { course: "LCM" },
    ],
  });
  const target = { ...action, editionId: start.editionId };
  let targetState = await api.publishStandardRevision({
    ...target, revisionId: start.id, expectedVersion: 0, mode: "manual", attested: true,
  });
  const published = (await db.query("SELECT evidence, edition_round FROM published_meets WHERE edition_id=$1", [target.editionId])).rows;
  assert.deepEqual(published.map((row) => row.edition_round), ["第51回", "第51回"]);
  assert.equal(start.evidence[0].verifiedAt, undefined);
  assert.equal(published[0].evidence[0].recordedAt, manualSource.recordedAt);
  assert.equal(published[0].evidence[0].observedAt, null);
  assert.match(published[0].evidence[0].verifiedAt, /^\d{4}-\d{2}-\d{2}T/);

  const publishedTimes = async () => (await db.query(`
    SELECT event_code, time_ms FROM published_standards WHERE revision_id=$1 ORDER BY event_code
  `, [targetState.activeRevisionId])).rows.map((row) => row.time_ms);
  const makeCandidate = (timeMs, source) => api.stageStandardRevision({
    ...context, ...target, expectedVersion: targetState.version,
    rows: [fifty, { ...hundred, timeMs }],
    evidence: source ? [{ ...manualSource, url: source }] : [],
  });
  const confirm = (revisionId) => api.publishStandardRevision({
    ...target, revisionId, expectedVersion: targetState.version, mode: "manual", attested: true,
  });
  const beforeHold = await makeCandidate(62010, "https://example.org/100m-corrected");
  targetState = await api.holdStandardEdition({
    ...target, expectedVersion: targetState.version, held: true, holdScopes: [scope],
  });
  targetState = await confirm(beforeHold.id);
  assert.deepEqual(await publishedTimes(), [62010, null], "A previously staged edit to 100 m does not reveal the held 50 m");
  const duringHold = await makeCandidate(62020, "https://example.org/100m-revised");
  targetState = await confirm(duringHold.id);
  assert.deepEqual(await publishedTimes(), [62020, null], "An edit staged during a hold leaves it in force");

  const inheritedOnly = await makeCandidate(62030, null);
  assert.ok(inheritedOnly.evidence.length && inheritedOnly.evidence.every((item) => item.inherited));
  await assert.rejects(() => confirm(inheritedOnly.id), { code: "unverified" });
  targetState = await api.rollbackStandardRevision({
    ...target, revisionId: start.id, expectedVersion: targetState.version,
  });
  assert.deepEqual(await publishedTimes(), [62000, null], "Rollback must also preserve a targeted hold");
  targetState = await api.holdStandardEdition({
    ...target, expectedVersion: targetState.version, held: true, holdScopes: [{ ...scope, eventCode: "FR_100" }],
  });
  assert.equal(targetState.holdScopes.length, 2, "Adding a hold leaves the earlier affected condition held");
  assert.deepEqual(await publishedTimes(), [null, null]);
  targetState = await api.holdStandardEdition({ ...target, expectedVersion: targetState.version, held: true });
  targetState = await api.holdStandardEdition({
    ...target, expectedVersion: targetState.version, held: true, holdScopes: [scope],
  });
  const fullHoldEdit = await makeCandidate(62040, "https://example.org/100m-full-hold");
  targetState = await confirm(fullHoldEdit.id);
  assert.equal(targetState.holdScopes, null);
  assert.deepEqual(await publishedTimes(), [null, null]);
  targetState = await api.holdStandardEdition({ ...target, expectedVersion: targetState.version, held: false });
  assert.deepEqual(await publishedTimes(), [62040, 29000], "Only explicit release restores visibility");

  targetState = await api.holdStandardEdition({
    ...target, expectedVersion: targetState.version, held: true, holdScopes: [scope],
  });
  const split = await api.stageStandardRevision({
    ...context, ...target, expectedVersion: targetState.version, evidence: [manualSource],
    rows: [
      { ...fifty, region: "22-in", gradeMin: 4, gradeMax: 6 },
      { ...fifty, region: "22-out", gradeMin: 4, gradeMax: 6, timeMs: 29010 },
      { ...hundred, timeMs: 62040 },
    ],
  });
  targetState = await confirm(split.id);
  assert.deepEqual(await publishedTimes(), [62040, null, null], "A common hold covers every contained new regional/grade row");
  targetState = await api.holdStandardEdition({ ...target, expectedVersion: targetState.version, held: false });
  targetState = await api.holdStandardEdition({
    ...target, expectedVersion: targetState.version, held: true,
    holdScopes: [{ ...scope, region: "22-in", gradeMin: 4, gradeMax: 6 }],
  });
  const beforeSplit = fullHoldEdit;
  targetState = await api.rollbackStandardRevision({
    ...target, revisionId: beforeSplit.id, expectedVersion: targetState.version,
  });
  assert.deepEqual(await publishedTimes(), [62040, 29000], "DB keeps a partially covered broad row for users outside the hold");
  assert.equal(targetState.holdScopes[0].region, "22-in");

  const unrelated = await api.findStandardEdition({ level: "national", season: 2026, name, venue: "乙会場" });
  assert.equal(unrelated.version, 1);
  assert.equal(unrelated.held, false);

  const { course, ...applicability } = scope;
  const annotation = { ...applicability, label: "区分A" };
  const printed = { ...applicability, eventCode: "BK_100", timeMs: 61980, reference: "printed",
    label: "原本掲載値", note: "参加資格は要確認", qualificationReview: true };
  const classCandidate = (entries, extra = {}) => api.stageStandardRevision({
    ...context, ...target, expectedVersion: targetState.version, rows: [fifty, { ...hundred, timeMs: 62040 }], evidence: [],
    members: [{ course, metadata: { officialClasses: entries } }], ...extra,
  });
  await assert.rejects(() => classCandidate([{ ...printed, timeMs: 61981 }]), { code: "invalid" });
  await assert.rejects(() => classCandidate([{ ...printed, qualificationReview: false }]), { code: "invalid" });
  await assert.rejects(() => classCandidate([{ ...printed, eventCode: "FR_50" }]), { code: "invalid" });
  await assert.rejects(() => classCandidate([{ ...annotation, eventCode: "BK_100" }]), { code: "invalid" });
  await assert.rejects(() => classCandidate([printed, printed]), { code: "invalid" });
  const unverifiedClasses = await classCandidate([annotation, printed]);
  assert.equal(unverifiedClasses.diff.changed.length, 0);
  assert.equal(unverifiedClasses.diff.termsChanged[0].officialClasses.after.length, 2);
  await assert.rejects(() => confirm(unverifiedClasses.id), { code: "unverified" });
  const withClasses = await classCandidate([printed, annotation], { evidence: [manualSource] });
  assert.equal(withClasses.contentHash, unverifiedClasses.contentHash, "Reordering a class table leaves the hash unchanged");
  targetState = await confirm(withClasses.id);
  const inheritedClasses = await api.stageStandardRevision({
    ...context, ...target, origin: "monitor", expectedVersion: targetState.version,
    rows: [fifty, { ...hundred, timeMs: 62050 }], evidence: [evidence("source class monitor")],
  });
  assert.equal(inheritedClasses.members.find((member) => member.course === course).metadata.officialClasses.length, 2);
  await assert.rejects(() => api.publishStandardRevision({ ...target, revisionId: inheritedClasses.id,
    expectedVersion: targetState.version, mode: "automatic" }), { code: "unverified" });
  const removedClasses = await classCandidate([], { evidence: [manualSource] });
  assert.notEqual(removedClasses.contentHash, withClasses.contentHash);
  assert.equal(removedClasses.contentHash, beforeSplit.contentHash, "A revision with no classes keeps the historical hash format");
  assert.deepEqual(removedClasses.diff.termsChanged[0].officialClasses.after, []);
  targetState = await confirm(removedClasses.id);
  assert.equal(targetState.activeRevisionId, removedClasses.id);

  console.log("Revision integration passed: baseline fidelity, exact times, source storage, stale writes, holds, publication, source-only classes, withdrawal and rollback.");
} finally {
  await db.close();
}
