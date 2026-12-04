import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { applyCurrentStandards, readCurrentStandards } from "./current-standards.mjs";
import { applySeedAndCurrentStandards } from "./seed.mjs";
import { generateCurrentStandardsSql } from "./generate-current-standards-sql.mjs";

const current = readCurrentStandards();
const db = await PGlite.create();
try {
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const entry of journal.entries) {
    await db.exec(readFileSync(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  }

  await db.query("BEGIN");
  const [first, ...rest] = current;
  const [firstRow, ...remainingRows] = first.rows;
  await applySeedAndCurrentStandards(db, [
    { ...first, rows: [{ ...firstRow, time_ms: firstRow.time_ms + 10 }, ...remainingRows] }, ...rest,
  ]);
  const changedSource = (await db.query(`
    SELECT evidence FROM published_meets WHERE level=$1 AND season=$2 AND course=$3 AND name=$4
  `, [first.level, first.season, first.course, first.name])).rows[0];
  assert.ok(changedSource.evidence.every((source) => source.confirmedOn === null),
    "A 0.01-second difference prevents either water course from borrowing the date of a shared source");
  await db.query("ROLLBACK");

  await db.query("BEGIN");
  const counts = await applySeedAndCurrentStandards(db, current);
  await db.query("COMMIT");
  assert.deepEqual(counts, { meets: 15, standards: 1954 });

  let officialRows = 0;
  for (const meet of current) {
    const { rows: [registered] } = await db.query(`
      SELECT id, evidence FROM published_meets WHERE level=$1 AND season=$2 AND course=$3 AND name=$4
    `, [meet.level, meet.season, meet.course, meet.name]);
    assert.ok(registered, meet.identity);
    assert.ok(registered.evidence.some((source) => source.url === meet.source.url
      && source.confirmedOn === "2026-09-09" && source.observedAt === null && source.verifiedAt == null),
    `The catalog verification day should match the exact official source and numbers: ${meet.identity}`);
    const { rows } = await db.query(`
      SELECT gender, age_min, age_max, event_code, time_ms FROM published_standards WHERE meet_id=$1
    `, [registered.id]);
    assert.equal(rows.length, meet.rows.length, meet.identity);
    for (const expected of meet.rows) {
      const actual = rows.find((row) => row.gender === expected.gender && row.age_min === expected.age_min
        && row.age_max === expected.age_max && row.event_code === expected.event_code);
      assert.equal(actual?.time_ms, expected.time_ms, `${meet.identity} ${JSON.stringify(expected)}`);
    }
    officialRows += rows.length;
  }
  assert.equal(officialRows, 1954);
  const sharedMeet = "全国JOCジュニアオリンピックカップ夏季水泳競技大会";
  const grouped = (await db.query(`
    SELECT edition_id FROM published_meets WHERE name = $1 AND season = 2026 AND course IN ('SCM', 'LCM')
  `, [sharedMeet])).rows;
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].edition_id, grouped[1].edition_id);
  const [{ count: allMeets }] = (await db.query("SELECT count(*)::int AS count FROM published_meets")).rows;
  assert.ok(allMeets > counts.meets);

  async function snapshot() {
    const { rows } = await db.query("SELECT * FROM published_standards ORDER BY id");
    return rows;
  }

  const before = await snapshot();
  await db.query("BEGIN");
  assert.deepEqual(await applySeedAndCurrentStandards(db, []), { meets: 0, standards: 0, skipped: true });
  await db.query("COMMIT");
  assert.deepEqual(await snapshot(), before);

  await assert.rejects(() => applyCurrentStandards(db, current.slice(0, 1)), { code: "55000" });
  await assert.rejects(() => db.exec(generateCurrentStandardsSql(current.slice(0, 1))), { code: "55000" });
  await db.query("ROLLBACK");
  assert.deepEqual(await snapshot(), before);

  await db.query("BEGIN");
  await assert.rejects(() => db.query("DELETE FROM standard_revisions"), { code: "23503" });
  await db.query("ROLLBACK");
  assert.deepEqual(await snapshot(), before);
  console.log(`Standards seed passed: ${counts.meets} official meet/course sets and ${officialRows} records verified; historical sets preserved; repeated and old writes blocked.`);
} finally {
  await db.close();
}
