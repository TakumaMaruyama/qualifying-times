import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { createExpansionDatabase, prepareRevisionInput, readExpansionCatalogs, revisionServiceFor, snapshotExpression } from "./prepare-standards-expansion.mjs";
import { officialClassSchema } from "../src/lib/official-class-schema.mjs";

const name = "コナミオープン水泳競技大会";
const venue = "東京アクアティクスセンター";
const hash = "eb53407e9004e8b112ec6419e46a1730dc3a0550aa8b25565f13c7786f4f7524";
const round = "第42回";
const eligibility = "日水連2026年度の登録選手。大会第1日の満年齢。2026年2月16日以降の公式・公認記録。該当区分にない種目は、上位区分の標準を突破した場合に予選のみのオープン参加可。リレーの標準なし。";
const previousEligibility = `${eligibility}対象年齢未確認のチャンピオンシップ、表記に疑義のある女子11歳以下短水路100m背泳ぎ・女子15〜16歳長水路200m平泳ぎを除く。`;
const publishedEligibility = `${eligibility}チャンピオンシップ（CS）欄は対象年齢の記載なし。`;
const expectedTerms = {
  round, kind: "open", tie: "unknown", sourceUrl: "https://www.konamiopen.jp/2027/file/information_1st.pdf",
};
const courses = ["LCM", "SCM"];
const rowsPerCourse = 185;
const championshipPerCourse = 32;
const catalogPath = fileURLToPath(new URL("../data/expansion/regional.json", import.meta.url));

export const konamiPreflightSql = `SELECT jsonb_build_object('edition', to_jsonb(e), 'revision', to_jsonb(r)) AS correction_input
FROM standard_editions e LEFT JOIN standard_revisions r ON r.id=e.active_revision_id AND r.edition_id=e.id
WHERE e.level='national' AND e.season=2026 AND e.name='${name}' AND e.venue='${venue}';\n`;

const jsonDigest = (value) => `encode(sha256(convert_to((${value})::text,'UTF8')), 'hex')`;
const rowDigest = (alias, timestamp) => jsonDigest(`to_jsonb(${alias}) || jsonb_build_object('${timestamp}', ${alias}.${timestamp} AT TIME ZONE 'UTC')`);
const holdDigest = (edition) => jsonDigest(`jsonb_build_array(${edition}.held, ${edition}.hold_reason, ${edition}.hold_scopes)`);
const publicRowsDigest = (edition) => `(SELECT ${jsonDigest(`coalesce(jsonb_agg(to_jsonb(s) - 'revision_id'
    || jsonb_build_object('created_at', s.created_at AT TIME ZONE 'UTC', 'updated_at', s.updated_at AT TIME ZONE 'UTC')
    ORDER BY s.id),'[]'::jsonb)`)} FROM published_standards s JOIN published_meets m ON m.id=s.meet_id
    AND m.revision_id=s.revision_id WHERE m.edition_id=${edition})`;
const publicMetadataDigest = (edition) => `(SELECT ${jsonDigest("coalesce(jsonb_agg(jsonb_build_array(m.course,m.metadata_json,m.evidence) ORDER BY m.course),'[]'::jsonb)")}
    FROM published_meets m WHERE m.edition_id=${edition})`;

export function readKonamiGroup(originalDirectory) {
  const [group] = readExpansionCatalogs([catalogPath], {
    originalDirectory,
    referenceOnly: true,
    includeMeet: (meet) => meet.level === "national" && meet.season === 2026 && meet.name === name && meet.venue === venue,
  });
  assert.deepEqual(group?.parts.map(({ member }) => member.course), courses);
  for (const { member, evidence, rows } of group.parts) {
    assert.equal(rows.length, rowsPerCourse);
    assert.deepEqual(member.metadata.standardTerms, { ...expectedTerms, eligibility: publishedEligibility });
    assert.equal(evidence.url, expectedTerms.sourceUrl);
    assert.equal(evidence.sha256, hash);
    assert.deepEqual(evidence.pages, [1, 3, 4]);
    const references = member.metadata.officialClasses.map((entry) => officialClassSchema.parse(entry));
    const championship = references.filter(({ reference }) => reference === "scope_unknown");
    const printed = references.filter(({ reference }) => reference === "printed");
    assert.equal(references.length, championshipPerCourse + 1);
    assert.equal(championship.length, championshipPerCourse);
    for (const [gender, distance] of [["M", "1500"], ["F", "800"]]) {
      const program = ["FR_50", "FR_100", "FR_200", "FR_400", `FR_${distance}`, "BK_50", "BK_100", "BK_200",
        "BR_50", "BR_100", "BR_200", "FL_50", "FL_100", "FL_200", "IM_200", "IM_400"].sort();
      assert.deepEqual(championship.filter((entry) => entry.gender === gender).map(({ eventCode }) => eventCode).sort(), program);
    }
    assert.ok(championship.every(({ label, qualificationReview }) => label === "CS" && qualificationReview === true));
    assert.deepEqual(printed.map(({ gender, eventCode, ageMin, ageMax, timeMs }) => [gender, eventCode, ageMin, ageMax, timeMs]),
      member.course === "SCM" ? [["F", "BK_100", 0, 11, 61980]] : [["F", "BR_200", 15, 16, 214600]]);
  }
  return group;
}

export function readKonamiExport(input) {
  const result = Array.isArray(input) && input.length === 1 ? input[0] : input;
  return result.correction_input ?? result;
}

export async function installKonamiBaseline(db, { edition, revision }) {
  await db.query(`INSERT INTO standard_editions SELECT * FROM jsonb_populate_record(NULL::standard_editions, $1::jsonb)`,
    [JSON.stringify({ ...edition, active_revision_id: null, display_revision_id: null })]);
  await db.query(`INSERT INTO standard_revisions SELECT * FROM jsonb_populate_record(NULL::standard_revisions, $1::jsonb)`,
    [JSON.stringify(revision)]);
  await db.query(`UPDATE standard_editions SET active_revision_id=$2, display_revision_id=$2 WHERE id=$1`, [edition.id, revision.id]);
}

function rowScopesAndTimes(rows) {
  return rows.map(({ course, gender, ageMin, ageMax, gradeMin, gradeMax, region, eventCode, timeMs }) =>
    JSON.stringify([course, gender, ageMin, ageMax, gradeMin, gradeMax, region, eventCode, timeMs])).sort();
}

function validateOriginalEvidence(revision, group) {
  const [priorEvidence] = revision.evidence;
  assert.ok(priorEvidence?.id && priorEvidence.recordedAt && priorEvidence.verifiedAt,
    "Expected the manually verified archived reference for the 370 published rows.");
  const source = group.parts[0].evidence;
  assert.ok(isDeepStrictEqual(revision.evidence, [{ ...source, id: priorEvidence.id, kind: "manual_reference", inherited: false,
    recordedAt: priorEvidence.recordedAt, verifiedAt: priorEvidence.verifiedAt }]),
    "The original evidence set differs from the reviewed reference. Review before updating.");
  assert.ok(isDeepStrictEqual(revision.public_evidence, [{ ...source, kind: priorEvidence.kind,
    recordedAt: priorEvidence.recordedAt, verifiedAt: priorEvidence.verifiedAt, confirmedOn: null, observedAt: null }]),
    "The original public evidence differs from the reviewed reference. Review before updating.");
  assert.deepEqual(revision.source_hashes, [hash], "Unexpected original source hashes. Review before updating.");
  assert.ok(revision.records.every(({ sourceId }) => sourceId === priorEvidence.id),
    "The 370 published rows must refer to the reviewed archived source.");
  return priorEvidence;
}

export async function prepareKonamiUpdate(before, originalDirectory) {
  const { edition, revision } = before;
  const group = readKonamiGroup(originalDirectory);
  assert.ok(edition?.level === "national" && edition.season === 2026 && edition.name === name && edition.venue === venue
    && edition.active_revision_id === revision?.id && edition.display_revision_id === revision?.id
    && revision.edition_id === edition.id && revision.status === "published", "Current published 2026 Konami edition is required.");
  assert.deepEqual(revision.members.map(({ course }) => course).sort(), courses);
  const courseUpdates = group.parts.map(({ member }) => {
    const original = revision.members.find(({ course }) => course === member.course);
    const { metadata, meetDate, meetEndDate } = original;
    assert.ok(meetDate === "2027-02-20" && meetEndDate === "2027-02-21" && metadata?.officialClasses === undefined,
      `${member.course}: the original dates and source-only class state must match the reviewed export.`);
    assert.ok(isDeepStrictEqual(metadata?.standardTerms, { ...expectedTerms, eligibility: previousEligibility }),
      `${member.course}: the published conditions differ from the reviewed Konami baseline. Review before updating.`);
    return { course: member.course, metadata: {
      ...metadata,
      standardTerms: { ...metadata.standardTerms, eligibility: publishedEligibility },
      officialClasses: member.metadata.officialClasses,
    } };
  });
  assert.deepEqual(rowScopesAndTimes(revision.records), rowScopesAndTimes(group.parts.flatMap(({ rows }) => rows)),
    "Existing 370 times and scopes must match the verified catalog.");
  const priorEvidence = validateOriginalEvidence(revision, group);

  const db = await createExpansionDatabase();
  try {
    await installKonamiBaseline(db, before);
    const api = revisionServiceFor(db);
    const target = { editionId: edition.id, expectedVersion: edition.version };
    const input = prepareRevisionInput(group, "第42回コナミオープン公式要項のCSおよび原本掲載値を照合して追加");
    const evidence = input.evidence.map((source) => ({ ...source, id: priorEvidence.id, recordedAt: priorEvidence.recordedAt }));
    // Keep every existing row ID, source ID, date, scope, and time value.
    const candidate = await api.stageStandardRevision({ ...input, ...target, evidence, members: courseUpdates,
      rows: revision.records, effectiveOn: revision.effective_on });
    for (const update of courseUpdates) {
      const candidateMember = candidate.members.find(({ course }) => course === update.course);
      const original = revision.members.find(({ course }) => course === update.course);
      assert.ok(isDeepStrictEqual(candidateMember, { ...original, metadata: update.metadata, updatedAt: candidateMember.updatedAt }),
        `${update.course}: publication must preserve the original member and all unrelated metadata.`);
    }
    assert.equal(candidate.diff.added.length + candidate.diff.removed.length + candidate.diff.changed.length, 0);
    const published = await api.publishStandardRevision({ ...target, revisionId: candidate.id, mode: "manual", attested: true,
      actor: input.actor, reason: input.reason });
    const { rows: [plan] } = await db.query(`SELECT
      ${rowDigest("old", "updated_at")} AS "beforeEditionHash",
      ${rowDigest("r", "created_at")} AS "beforeRevisionHash",
      ${rowDigest("n", "created_at")} AS "newRevisionHash",
      ${rowDigest("a", "created_at")} AS "newActionHash",
      to_jsonb(n) - 'records' AS "newRevision",
      to_jsonb(a) AS "newAction",
      ${holdDigest("old")} AS "holdStateHash",
      ${publicRowsDigest("old.id")} AS "publicRowsHash",
      ${publicMetadataDigest("old.id")} AS "newPublicMetadataHash"
      FROM jsonb_populate_record(NULL::standard_editions, $1::jsonb) old
      JOIN standard_revisions r ON r.id=old.active_revision_id AND r.edition_id=old.id
      JOIN standard_revisions n ON n.id=$2 AND n.edition_id=old.id
      JOIN standard_revision_actions a ON a.edition_id=old.id AND a.version=$3
      WHERE n.records=r.records`, [JSON.stringify(edition), candidate.id, published.version]);
    assert.ok(plan, "The new revision must preserve the entire sorted records snapshot.");
    const [refreshedEvidence] = plan.newRevision.evidence;
    assert.ok(refreshedEvidence?.verifiedAt, "The new revision must attest to the official reference.");
    assert.deepEqual(plan.newRevision.evidence, [{ ...priorEvidence, verifiedAt: refreshedEvidence.verifiedAt }]);
    assert.deepEqual(plan.newRevision.public_evidence, [{ ...revision.public_evidence[0], verifiedAt: refreshedEvidence.verifiedAt }]);
    return { ...plan, editionId: edition.id, beforeRevisionId: revision.id };
  } finally {
    await db.close();
  }
}

function checksSql(payloadExpression) {
  return `WITH payload AS (SELECT ${payloadExpression} AS p), checks AS (
  SELECT e.id AS edition_id, e.version, old.id AS original_revision_id, e.active_revision_id AS active_revision_id,
    jsonb_array_length(old.records) AS preserved_rows,
    coalesce(${rowDigest("old", "created_at")}=p->>'beforeRevisionHash',false) AS original_preserved,
    coalesce(${rowDigest("e", "updated_at")}=p->>'beforeEditionHash',false) AS edition_matches_export,
    coalesce(${rowDigest("live", "created_at")}=p->>'newRevisionHash',false) AS approved_revision_published,
    coalesce(${rowDigest("a", "created_at")}=p->>'newActionHash',false) AS action_audited,
    coalesce(e.display_revision_id=live.id AND e.version=a.version
      AND ${holdDigest("e")}=p->>'holdStateHash',false) AS publication_current,
    a.id IS NOT NULL AS action_exists,
    ${publicRowsDigest("e.id")}=p->>'publicRowsHash' AS public_rows_preserved,
    ${publicMetadataDigest("e.id")}=p->>'newPublicMetadataHash' AS metadata_and_evidence_verified,
    (SELECT count(*) FROM published_meets m CROSS JOIN LATERAL jsonb_array_elements(m.metadata_json->'officialClasses') c
      WHERE m.edition_id=e.id AND c->>'reference'='scope_unknown') AS championship_references,
    (SELECT count(*) FROM published_meets m CROSS JOIN LATERAL jsonb_array_elements(m.metadata_json->'officialClasses') c
      WHERE m.edition_id=e.id AND c->>'reference'='printed') AS printed_references
  FROM payload LEFT JOIN standard_editions e ON e.id=(p->>'editionId')::uuid
  LEFT JOIN standard_revisions old ON old.id=(p->>'beforeRevisionId')::uuid AND old.edition_id=e.id
  LEFT JOIN standard_revisions live ON live.id=e.active_revision_id AND live.edition_id=e.id
  LEFT JOIN standard_revision_actions a ON a.edition_id=e.id AND a.version=(p->'newAction'->>'version')::int
)
SELECT CASE WHEN original_preserved AND public_rows_preserved AND approved_revision_published AND action_audited
    AND publication_current AND metadata_and_evidence_verified AND preserved_rows=${rowsPerCourse * 2}
    AND championship_references=${championshipPerCourse * 2} AND printed_references=2 THEN 'verified'
  WHEN original_preserved AND public_rows_preserved AND edition_matches_export AND NOT action_exists THEN 'ready'
  ELSE 'review_required' END AS status, checks.* FROM checks`;
}

export function konamiVerifySql(plan) {
  return checksSql(snapshotExpression(plan));
}

export function konamiApplySql(plan) {
  const verify = checksSql("deploy_plan");
  return `-- Apply only to the reviewed current edition. A changed baseline aborts the entire statement.
DO $konami_reference_update$
DECLARE
  deploy_plan jsonb := ${snapshotExpression(plan)};
  target_edition standard_editions;
  previous_record standard_revisions;
  approved_revision standard_revisions := jsonb_populate_record(NULL::standard_revisions,deploy_plan->'newRevision');
  approved_action standard_revision_actions := jsonb_populate_record(NULL::standard_revision_actions,deploy_plan->'newAction');
  state text;
BEGIN
  SELECT * INTO STRICT target_edition FROM standard_editions WHERE id=(deploy_plan->>'editionId')::uuid FOR UPDATE;
  SELECT * INTO STRICT previous_record FROM standard_revisions WHERE id=(deploy_plan->>'beforeRevisionId')::uuid
    AND edition_id=target_edition.id FOR SHARE;
  SELECT status INTO STRICT state FROM (${verify}) verified;
  IF state='verified' THEN RETURN; END IF;
  IF state<>'ready' THEN RAISE EXCEPTION 'The Konami edition has moved or its export differs. Re-export and review.'; END IF;
  IF EXISTS (SELECT 1 FROM standard_revisions r WHERE r.edition_id=target_edition.id AND r.status='withdrawn'
    AND (r.content_hash IS NULL OR r.content_hash=approved_revision.content_hash OR (cardinality(r.source_hashes)>0
      AND r.source_hashes <@ approved_revision.source_hashes AND r.source_hashes @> approved_revision.source_hashes))) THEN
    RAISE EXCEPTION 'A withdrawn revision matches the approved source or content.';
  END IF;
  approved_revision.records := previous_record.records;
  INSERT INTO standard_revisions SELECT approved_revision.*;
  INSERT INTO standard_revision_actions SELECT approved_action.*;
  UPDATE standard_editions SET active_revision_id=approved_revision.id, display_revision_id=approved_revision.id,
    version=approved_action.version, updated_at=now() WHERE id=target_edition.id;
  SELECT status INTO STRICT state FROM (${verify}) verified;
  IF state<>'verified' THEN RAISE EXCEPTION 'The approved Konami revision did not verify. All changes rolled back.'; END IF;
END $konami_reference_update$;\n`;
}

const isEntryPoint = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntryPoint) {
  const [mode, input, archive] = process.argv.slice(2);
  if (mode === "--preflight" && !input) process.stdout.write(konamiPreflightSql);
  else if (mode === "--prepare" && input && archive) {
    const before = readKonamiExport(JSON.parse(readFileSync(input, "utf8")));
    process.stdout.write(JSON.stringify(await prepareKonamiUpdate(before, archive)) + "\n");
  } else if (["--apply", "--verify"].includes(mode) && input && !archive) {
    const plan = JSON.parse(readFileSync(input, "utf8"));
    process.stdout.write(mode === "--apply" ? konamiApplySql(plan) : konamiVerifySql(plan) + ";\n");
  } else {
    console.error("Usage: --preflight | --prepare exported-edition.json original-directory | --apply|--verify prepared-plan.json");
    process.exitCode = 1;
  }
}
