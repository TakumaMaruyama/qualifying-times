import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";

import { expansionApplySql, expansionVerifySql, prepareExpansionSnapshot, readExpansionCatalogs } from "./prepare-standards-expansion.mjs";
import { createStandardRevisionService } from "../src/lib/standard-revision-store.mjs";

const temp = await mkdtemp(join(tmpdir(), "standards-expansion-test-"));
const db = await PGlite.create();
try {
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) {
    await db.exec(await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8"));
  }
  const name = "A 公式'・$apply$・\\・全国";
  const original = "%PDF-1.7\nFixture original\n";
  const hash = createHash("sha256").update(original).digest("hex");
  const sample = { asOf: "2026-12-04", meets: [{
    level: "national", season: 2026, name, course: "LCM",
    meetMetadata: { standardTerms: { kind: "selection", eligibilityPeriod: { start: "2026-04-01", end: "2027-03-31" },
      selection: "指定競技会の記録を選考対象とする。", tie: "not_allowed" } },
    source: { title: "公式資料", url: "https://example.org/table.pdf", pages: [2], sha256: hash, originalPath: "table.pdf" },
    rows: [{ gender: "M", age_min: 0, age_max: 120, grade_min: 10, grade_max: 13, event_code: "FR_50", time: "25.01" }],
  }] };
  const scm = { ...sample.meets[0], course: "SCM", rows: [{ ...sample.meets[0].rows[0], time: "24.99" }] };
  const regional = { ...sample.meets[0], level: "kyushu", district: "tokai", name: "地区試験", meetMetadata: null };
  sample.meets.push(scm, regional);
  const path = join(temp, "verified.json");
  await writeFile(join(temp, "table.pdf"), original);
  await writeFile(path, JSON.stringify(sample));
  await writeFile(join(temp, `${hash}.pdf`), "%PDF-1.7\nWrong original\n");
  assert.throws(() => readExpansionCatalogs([path], { referenceOnly: true }), /SHA-256 differs/);
  await writeFile(join(temp, `${hash}.pdf`), original);
  const groups = readExpansionCatalogs([path]);
  const reference = readExpansionCatalogs([path], { referenceOnly: true })[0].parts[0].evidence;
  assert.equal(reference.sha256, hash);
  assert.equal(reference.bodyBase64, undefined);
  const snapshot = await prepareExpansionSnapshot(groups);
  assert.equal(snapshot.standard_editions.length, 2);
  assert.equal(snapshot.standard_revisions.find(({ members }) => members.length === 2).evidence.length, 1);
  const verify = expansionVerifySql(snapshot);
  const apply = expansionApplySql(snapshot);
  const statuses = async () => (await db.query(verify)).rows.map(({ status }) => status);
  assert.deepEqual(await statuses(), ["ready", "ready"]);

  const api = createStandardRevisionService({ query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) });
  const before = await api.stageStandardRevision({ edition: { level: "kyushu", season: 2026, name: regional.name, district: "tokai" },
    expectedVersion: 0, origin: "manual", actor: "test", reason: "Existing edition",
    rows: [{ course: "LCM", gender: "M", ageMin: 0, ageMax: 120, eventCode: "FR_50", timeMs: 20000 }],
    evidence: [{ title: "固定済み資料", url: "https://example.org/existing.pdf" }],
  });
  await assert.rejects(() => db.exec(apply), /Existing standards edition conflicts/);
  assert.deepEqual(await statuses(), ["ready", "collision"], "The preceding new edition is rolled back together with the collision");
  assert.equal((await api.getStandardRevision(before.editionId, before.id)).rows[0].timeMs, 20000);

  const withoutConflict = await prepareExpansionSnapshot(groups.filter((group) => group.identity.level === "national"));
  const applyNational = expansionApplySql(withoutConflict);
  await db.exec(applyNational);
  assert.deepEqual(await statuses(), ["verified", "collision"]);
  const beforeReplay = await db.query(`SELECT * FROM standard_editions ORDER BY id`);
  await db.exec(applyNational);
  await db.exec(expansionApplySql(await prepareExpansionSnapshot(groups.filter((group) => group.identity.level === "national"))));
  assert.deepEqual((await db.query(`SELECT * FROM standard_editions ORDER BY id`)).rows, beforeReplay.rows);
  const result = (await db.query(`SELECT m.course, s.time_ms, m.evidence FROM published_meets m JOIN published_standards s
    ON m.id=s.meet_id AND m.revision_id=s.revision_id ORDER BY m.course::text`)).rows;
  assert.deepEqual(result.map(({ course, time_ms }) => [course, time_ms]), [["LCM", 25010], ["SCM", 24990]]);
  assert.ok(result.every(({ evidence }) => evidence[0].verifiedAt && evidence[0].sha256 && !evidence[0].bodyBase64));
  const state = await api.getRevisionState(withoutConflict.standard_editions[0].id);
  const recovered = await api.getStandardRevision(state.id, state.activeRevisionId);
  assert.match(Buffer.from(recovered.evidence[0].bodyBase64, "base64").toString(), /^%PDF-/);
  assert.equal(recovered.members[0].metadata.standardTerms.selection, "指定競技会の記録を選考対象とする。");
  await api.withdrawStandardRevision({ editionId: state.id, revisionId: state.activeRevisionId, expectedVersion: state.version,
    actor: "test", reason: "Correction recovery fixture",
  });
  await db.exec(applyNational);
  assert.deepEqual(await statuses(), ["current_changed", "collision"], "Re-applying leaves a withdrawn edition in its current state");
  assert.ok((await db.query("SELECT time_ms FROM published_standards")).rows.every(({ time_ms }) => time_ms === null));

  sample.meets[0].rows[0].time = "25.011";
  await writeFile(path, JSON.stringify(sample));
  assert.throws(() => readExpansionCatalogs([path]), /pattern/);
  console.log("Expansion SQL, atomic collision, repeated application, evidence, search views and withdrawal passed.");
} finally {
  await db.close();
  await rm(temp, { recursive: true, force: true });
}
