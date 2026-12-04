import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  createExpansionDatabase, prepareRevisionInput, readExpansionCatalogs, revisionServiceFor, snapshotExpression,
} from "./prepare-standards-expansion.mjs";

const meetId = "c174ba8b-8c5f-44f7-b262-778bbad538ec";
const meetName = "西日本年齢別";
const rowCount = 204;
const course = "ANY";

const publicRows = `SELECT coalesce(jsonb_agg(jsonb_build_array(s.gender, s.age_min, s.age_max, s.grade_min, s.grade_max,
  s.region, s.event_code, s.time_ms, s.source_id) ORDER BY s.gender, s.age_min, s.age_max, s.grade_min, s.grade_max,
  s.region, s.event_code, s.time_ms), '[]'::jsonb)
  FROM published_standards s JOIN published_meets m ON m.id=s.meet_id AND m.revision_id=s.revision_id
  WHERE m.edition_id = active_edition.id`;

export async function prepareWesternCorrection(before, group) {
  const { edition, revision } = before;
  if (!edition || !revision || edition.level !== "kyushu" || (edition.district ?? "kyushu") !== "kyushu"
    || edition.season !== 2026 || edition.name !== meetName || edition.active_revision_id !== revision.id
    || edition.display_revision_id !== revision.id || revision.edition_id !== edition.id || revision.status !== "published"
    || revision.members.length !== 1 || revision.members[0].id !== meetId || revision.members[0].course !== course
    || revision.records.length !== rowCount) {
    throw new Error("Expected the current published 2026 western age-group edition with its 204 rows and original meet ID.");
  }
  if (!group || group.parts.length !== 1 || group.parts[0].member.course !== course || group.parts[0].rows.length !== rowCount) {
    throw new Error("Expected only the 204 verified rows of the 2026 western age-group original.");
  }
  const db = await createExpansionDatabase();
  try {
    await db.query(`INSERT INTO standard_editions SELECT * FROM jsonb_populate_record(NULL::standard_editions, $1::jsonb)`, [
      JSON.stringify({ ...edition, active_revision_id: null, display_revision_id: null }),
    ]);
    await db.query(`INSERT INTO standard_revisions SELECT * FROM jsonb_populate_record(NULL::standard_revisions, $1::jsonb)`, [JSON.stringify(revision)]);
    await db.query(`UPDATE standard_editions SET active_revision_id=$2,display_revision_id=$2 WHERE id=$1`, [edition.id, revision.id]);
    const api = revisionServiceFor(db);
    const payload = prepareRevisionInput(group, "西日本年齢別の確定表を全行再照合した手動訂正");
    const target = { editionId: edition.id, expectedVersion: edition.version };
    const members = payload.members.map((member) => ({ ...member, meetDate: member.meetDate ?? undefined, meetEndDate: member.meetEndDate ?? undefined }));
    const candidate = await api.stageStandardRevision({ ...payload, ...target, members });
    const published = await api.publishStandardRevision({ ...target, revisionId: candidate.id, mode: "manual", attested: true,
      actor: payload.actor, reason: payload.reason });
    const { rows: [record] } = await db.query(`SELECT
      (SELECT to_jsonb(r) FROM standard_revisions r WHERE r.id=$1) AS revision,
      (SELECT to_jsonb(a) FROM standard_revision_actions a WHERE a.edition_id=active_edition.id AND a.version=$2) AS action,
      (${publicRows}) AS "publicRows"
      FROM standard_editions active_edition WHERE id=$3`, [candidate.id, published.version, edition.id]);
    return { before, after: record };
  } finally {
    await db.close();
  }
}

export function westernCorrectionApplySql(correction) {
  return `-- Correct the explicitly reviewed version. The existing revision and any holds are preserved.
DO $correction$
DECLARE
  change_data jsonb := ${snapshotExpression(correction)};
  expected_edition standard_editions := jsonb_populate_record(NULL::standard_editions, change_data->'before'->'edition');
  expected_revision standard_revisions := jsonb_populate_record(NULL::standard_revisions, change_data->'before'->'revision');
  new_revision standard_revisions := jsonb_populate_record(NULL::standard_revisions, change_data->'after'->'revision');
  new_action standard_revision_actions := jsonb_populate_record(NULL::standard_revision_actions, change_data->'after'->'action');
  active_edition standard_editions;
  active_revision standard_revisions;
  observed_rows jsonb;
BEGIN
  SELECT * INTO STRICT active_edition FROM standard_editions WHERE id=expected_edition.id FOR UPDATE;
  SELECT * INTO STRICT active_revision FROM standard_revisions WHERE id=expected_revision.id AND edition_id=active_edition.id;
  IF to_jsonb(active_revision) <> to_jsonb(expected_revision) THEN
    RAISE EXCEPTION 'The original western age-group revision has changed.';
  END IF;
  IF EXISTS (SELECT FROM standard_revision_actions a JOIN standard_revisions r
    ON r.id=a.target_revision_id AND r.edition_id=a.edition_id
    WHERE a.edition_id=active_edition.id AND a.version=new_action.version AND a.actor=new_action.actor
      AND a.reason=new_action.reason AND a.action='publish' AND r.base_revision_id=expected_revision.id
      AND r.content_hash=new_revision.content_hash) THEN
    RAISE NOTICE 'The requested correction was already applied.';
    RETURN;
  END IF;
  IF to_jsonb(active_edition) <> to_jsonb(expected_edition) THEN
    RAISE EXCEPTION 'The edition version, active revision, or hold has changed. Export and review again.';
  END IF;
  IF EXISTS (SELECT FROM standard_revisions r WHERE r.edition_id=active_edition.id AND r.status='withdrawn'
    AND (r.content_hash IS NULL OR r.content_hash=new_revision.content_hash OR (
      cardinality(r.source_hashes)>0 AND r.source_hashes <@ new_revision.source_hashes AND r.source_hashes @> new_revision.source_hashes))) THEN
    RAISE EXCEPTION 'A withdrawn edition may match the correction. Review the history in the admin UI.';
  END IF;
  INSERT INTO standard_revisions SELECT new_revision.*;
  INSERT INTO standard_revision_actions SELECT new_action.*;
  UPDATE standard_editions SET active_revision_id=new_revision.id, display_revision_id=new_revision.id,
    version=new_action.version, updated_at=now() WHERE id=active_edition.id;
  SELECT (${publicRows}) INTO observed_rows;
  IF observed_rows <> change_data->'after'->'publicRows' THEN
    RAISE EXCEPTION 'Published rows differ from the reviewed version or existing hold.';
  END IF;
END $correction$;
`;
}

export function westernCorrectionVerifySql(correction) {
  return `WITH payload AS (SELECT ${snapshotExpression(correction)} AS change_data), expected AS (
    SELECT change_data, change_data->'before'->'edition' AS edition,
      jsonb_populate_record(NULL::standard_revisions, change_data->'before'->'revision') AS original,
      jsonb_populate_record(NULL::standard_revisions, change_data->'after'->'revision') AS corrected,
      jsonb_populate_record(NULL::standard_revision_actions, change_data->'after'->'action') AS action
    FROM payload
  )
  SELECT active_edition.id AS edition_id, active_edition.version, old.id AS original_revision_id, live.id AS published_revision_id,
    jsonb_array_length(old.records) AS preserved_rows, jsonb_array_length(live.records) AS published_rows,
    coalesce(to_jsonb(old) = to_jsonb(expected.original), false) AS original_preserved,
    coalesce((active_edition.held, active_edition.hold_reason, active_edition.hold_scopes) IS NOT DISTINCT FROM
      ((expected.edition->>'held')::boolean, expected.edition->>'hold_reason', nullif(expected.edition->'hold_scopes', 'null'::jsonb)), false) AS hold_preserved,
    coalesce(old.id=history.old_revision_id AND history.new_revision_id=live.id AND history.action='publish'
      AND history.reason=(expected.action).reason, false) AS correction_audited,
    coalesce(live.content_hash=(expected.corrected).content_hash AND (
      SELECT jsonb_agg(source - 'recordedAt' - 'verifiedAt' ORDER BY ordinal)
      FROM jsonb_array_elements(live.public_evidence) WITH ORDINALITY AS evidence(source, ordinal)
      WHERE source->>'verifiedAt' IS NOT NULL
    )=(
      SELECT jsonb_agg(source - 'recordedAt' - 'verifiedAt' ORDER BY ordinal)
      FROM jsonb_array_elements((expected.corrected).public_evidence) WITH ORDINALITY AS evidence(source, ordinal)
    ) AND (
      SELECT jsonb_agg(value - 8 ORDER BY ordinal)
      FROM jsonb_array_elements((${publicRows})) WITH ORDINALITY AS records(value, ordinal)
    )=(
      SELECT jsonb_agg(value - 8 ORDER BY ordinal)
      FROM jsonb_array_elements(expected.change_data->'after'->'publicRows') WITH ORDINALITY AS records(value, ordinal)
    ), false) AS published_verified
  FROM expected JOIN standard_editions active_edition ON active_edition.id=(expected.edition->>'id')::uuid
  LEFT JOIN standard_revisions old ON old.id=(expected.original).id
  LEFT JOIN standard_revisions live ON live.id=active_edition.active_revision_id
  LEFT JOIN standard_revision_actions history ON history.edition_id=active_edition.id AND history.version=(expected.action).version;
`;
}

const isEntryPoint = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntryPoint) {
  const [mode, beforePath, regionalPath, originalDirectory] = process.argv.slice(2);
  if (!["--apply", "--verify"].includes(mode) || !beforePath || !regionalPath || !originalDirectory) {
    console.error("Usage: node scripts/prepare-western-age-correction.mjs --apply|--verify current-edition.json regional.json original-directory");
    process.exitCode = 1;
  } else {
    const exportJson = JSON.parse(readFileSync(beforePath, "utf8"));
    const exported = Array.isArray(exportJson) && exportJson.length === 1 ? exportJson[0] : exportJson;
    const before = exported.correction_input ?? exported;
    const group = readExpansionCatalogs([regionalPath], { originalDirectory, referenceOnly: true })
      .find(({ identity }) => identity.level === "kyushu" && identity.season === 2026 && identity.name === meetName);
    const correction = await prepareWesternCorrection(before, group);
    process.stdout.write(mode === "--apply" ? westernCorrectionApplySql(correction) : westernCorrectionVerifySql(correction));
  }
}
