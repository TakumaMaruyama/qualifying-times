import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createExpansionDatabase, prepareExpansionSnapshot, revisionServiceFor } from "./prepare-standards-expansion.mjs";
import { installKonamiBaseline, konamiApplySql, konamiPreflightSql, konamiVerifySql, prepareKonamiUpdate, readKonamiExport, readKonamiGroup } from "./prepare-konami-reference-update.mjs";

const [archive = ".local/standards-source-archive", exportPath, planPath] = process.argv.slice(2);
const group = readKonamiGroup(archive);
const before = exportPath ? readKonamiExport(JSON.parse(readFileSync(exportPath, "utf8"))) : await (async () => {
  for (const { member } of group.parts) {
    delete member.metadata.officialClasses;
    member.metadata.standardTerms.eligibility = member.metadata.standardTerms.eligibility.replace(
      "チャンピオンシップ（CS）欄は対象年齢の記載なし。",
      "対象年齢未確認のチャンピオンシップ、表記に疑義のある女子11歳以下短水路100m背泳ぎ・女子15〜16歳長水路200m平泳ぎを除く。");
  }
  const baseline = await prepareExpansionSnapshot([group]);
  return { edition: baseline.standard_editions[0], revision: baseline.standard_revisions[0] };
})();

const otherTie = structuredClone(before);
otherTie.revision.members.find(({ course }) => course === "SCM").metadata.standardTerms.tie = "not_allowed";
await assert.rejects(() => prepareKonamiUpdate(otherTie, archive), /SCM: the published conditions differ/);
const otherEligibility = structuredClone(before);
otherEligibility.revision.members.find(({ course }) => course === "LCM").metadata.standardTerms.eligibility += "主催者の追加条件。";
await assert.rejects(() => prepareKonamiUpdate(otherEligibility, archive), /LCM: the published conditions differ/);
const extraEvidence = structuredClone(before);
extraEvidence.revision.evidence.push({ title: "追加の補助資料", url: "https://example.org/additional-evidence.pdf" });
await assert.rejects(() => prepareKonamiUpdate(extraEvidence, archive), /The original evidence set differs/);
const extraSourceField = structuredClone(before);
extraSourceField.revision.evidence[0].verification = { method: "additional cross-check" };
await assert.rejects(() => prepareKonamiUpdate(extraSourceField, archive), /The original evidence set differs/);
const extraMetadata = structuredClone(before);
const record = { text: "他の表示設定", values: [1, 2] };
extraMetadata.revision.members.find(({ course }) => course === "SCM").metadata.otherSettings = record;
const extraMetadataPlan = await prepareKonamiUpdate(extraMetadata, archive);
assert.deepEqual(extraMetadataPlan.newRevision.members.find(({ course }) => course === "SCM").metadata.otherSettings, record);

const plan = planPath ? JSON.parse(readFileSync(planPath, "utf8")) : await prepareKonamiUpdate(before, archive);

// Independent second transcription from the PDFium render. The columns follow the original PDF.
const sourceRead = [
  ["FR_50", 22280, 22980, 25650, 26120], ["FR_100", 48900, 50340, 55560, 56760],
  ["FR_200", 107140, 110370, 119760, 122900], ["FR_400", 228660, 234590, 252860, 258640],
  ["FR_1500/FR_800", 907930, 927510, 519950, 530860],
  ["BK_50", 24840, 26380, 28270, 29730], ["BK_100", 53380, 56400, 60660, 63370],
  ["BK_200", 117570, 122620, 131650, 136820],
  ["BR_50", 27430, 28300, 31980, 32860], ["BR_100", 59290, 61890, 68530, 70550],
  ["BR_200", 128160, 133700, 146510, 150920],
  ["FL_50", 23700, 24420, 27120, 27670], ["FL_100", 52430, 53740, 59370, 60600],
  ["FL_200", 116410, 120120, 130410, 134080],
  ["IM_200", 118760, 123050, 133660, 137350], ["IM_400", 253150, 263630, 282360, 290570],
];
for (const [eventCodes, ...marks] of sourceRead) {
  const [men, women = men] = eventCodes.split("/");
  const combinations = [["SCM", "M", men], ["LCM", "M", men], ["SCM", "F", women], ["LCM", "F", women]];
  for (const [i, [course, gender, code]] of combinations.entries()) {
    const entries = plan.newRevision.members.find((member) => member.course === course).metadata.officialClasses;
    assert.equal(entries.find((entry) => entry.reference === "scope_unknown" && entry.gender === gender && entry.eventCode === code)?.timeMs,
      marks[i], `${course} ${gender} ${code}`);
  }
}

const db = await createExpansionDatabase();
try {
  await installKonamiBaseline(db, before);
  const result = async () => (await db.query(konamiVerifySql(plan))).rows[0];
  const publicTimes = async () => (await db.query(`SELECT s.id,s.meet_id,s.time_ms,s.source_id
    FROM published_standards s ORDER BY s.id`)).rows;
  const originalTimes = await publicTimes();
  assert.equal(originalTimes.length, 370);
  assert.equal((await db.query(konamiPreflightSql)).rows.length, 1);
  assert.equal((await result()).status, "ready");
  await assert.rejects(() => db.exec(konamiApplySql({ ...plan, newPublicMetadataHash: "wrong" })), /All changes rolled back/);
  assert.equal((await result()).status, "ready", "Failed post-check does not leave a revision or new action");
  await db.exec(konamiApplySql(plan));
  const applied = await result();
  assert.equal(applied.status, "verified");
  assert.equal(Number(applied.championship_references), 64);
  assert.equal(Number(applied.printed_references), 2);
  assert.deepEqual(await publicTimes(), originalTimes);
  await db.exec(konamiApplySql(plan));
  await db.exec("SET TIME ZONE 'Asia/Tokyo'");
  assert.deepEqual(await result(), applied, "Verification is independent of connection timezone and replay is a no-op");
  const api = revisionServiceFor(db);
  const afterRollback = await api.rollbackStandardRevision({ editionId: before.edition.id,
    expectedVersion: applied.version, revisionId: before.revision.id, actor: "test", reason: "Konami verified rollback test" });
  assert.equal(afterRollback.activeRevisionId, before.revision.id);
  assert.deepEqual(await publicTimes(), originalTimes);
  assert.equal((await result()).status, "review_required");
  await assert.rejects(() => db.exec(konamiApplySql(plan)), /edition has moved/);
  console.log("Konami: 64 CS and two printed-only values verified, 370 public standards preserved, guarded apply, replay, and rollback passed.");
} finally {
  await db.close();
}
