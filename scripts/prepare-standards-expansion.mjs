import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";

import { createStandardRevisionService } from "../src/lib/standard-revision-store.mjs";

const courses = z.enum(["SCM", "LCM", "ANY"]);
const districts = z.enum(["hokkaido", "tohoku", "kanto", "hokuriku", "shinetsu", "tokai", "kinki", "chugoku", "shikoku", "kyushu"]);
const text = z.string().trim().min(1);
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password;
});
const source = z.object({
  title: text, url, pages: z.array(z.number().int().nonnegative()).nullable(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  originalPath: text.optional(),
});
const row = z.object({
  gender: z.enum(["M", "F"]), age_min: z.number().int(), age_max: z.number().int(),
  grade_min: z.number().int().nullish(), grade_max: z.number().int().nullish(), region: text.nullish(),
  event_code: text, time: z.string().regex(/^(?:\d{1,3}|\d{1,2}:[0-5]\d)\.\d{2}$/),
});
const meet = z.object({
  level: z.enum(["national", "kyushu", "kagoshima"]), season: z.number().int(), name: text, course: courses,
  district: districts.nullish(), venue: text.nullish(), meetDate: z.iso.date().nullish(), meetDateEnd: z.iso.date().nullish(),
  meetMetadata: z.record(z.string(), z.unknown()).nullish(), effectiveOn: z.iso.date().nullish(),
  source, rows: z.array(row).min(1),
}).refine((value) => (value.level === "kyushu") === Boolean(value.district), {
  message: "Specify a district for each regional event only.",
});
const catalog = z.object({ asOf: z.iso.date(), meets: z.array(meet).min(1) });
const mediaTypes = { ".pdf": "application/pdf", ".html": "text/html", ".htm": "text/html", ".csv": "text/csv", ".txt": "text/plain", ".json": "application/json" };
const actor = "standards-expansion";
const sha256 = (input) => createHash("sha256").update(input).digest("hex");
const encode = (value) => JSON.stringify(value);
const sortText = (left, right) => left < right ? -1 : left > right ? 1 : 0;

function parseTime(time) {
  const [whole, hundredths] = time.split(".");
  const [first, second] = whole.split(":");
  const seconds = second === undefined ? Number(first) : Number(first) * 60 + Number(second);
  return seconds * 1000 + Number(hundredths) * 10;
}

function officialEvidence(item, catalogFile, { originalDirectory, referenceOnly }) {
  const { originalPath, ...reference } = item.source;
  const directory = originalDirectory ?? dirname(catalogFile);
  const candidates = Object.keys(mediaTypes).map((extension) => resolve(directory, reference.sha256 + extension));
  if (originalPath) candidates.push(resolve(directory, originalPath));
  const file = candidates.find(existsSync);
  if (!file) throw new Error(`Cannot find original for ${item.name} (${reference.sha256}) in ${directory}`);
  const mediaType = mediaTypes[extname(file).toLowerCase()];
  if (!mediaType) throw new Error(`Unsupported original type for ${item.name}: ${file}`);
  const body = readFileSync(file);
  if (mediaType === "application/pdf" && !body.subarray(0, 1024).includes("%PDF-")) {
    throw new Error(`Invalid PDF original for ${item.name}: ${file}`);
  }
  if (sha256(body) !== reference.sha256) throw new Error(`Original SHA-256 differs for ${item.name}: ${file}`);
  return referenceOnly ? reference : { ...reference, mediaType, bodyBase64: body.toString("base64") };
}

export function readExpansionCatalogs(paths, options = {}) {
  const groups = new Map();
  for (const path of paths) {
    const { meets } = catalog.parse(JSON.parse(readFileSync(path, "utf8")));
    for (const item of meets) {
      if (options.includeMeet && !options.includeMeet(item)) continue;
      const { level, season, name, course, district = null, venue = null, meetDate = null, meetDateEnd = null,
        meetMetadata = null, effectiveOn = null } = item;
      const identity = { level, season, name, district, venue, round: meetMetadata?.standardTerms?.round ?? null };
      const key = encode([level, season, name, district]);
      const existing = groups.get(key);
      if (existing && (encode(existing.identity) !== encode(identity) || existing.effectiveOn !== effectiveOn)) {
        throw new Error(`Different editions or effective dates in the same new-edition group: ${key}`);
      }
      const group = existing ?? { identity, effectiveOn, parts: [] };
      if (group.parts.some((part) => part.member.course === course)) throw new Error(`Duplicate ${course} table: ${key}`);
      const evidence = officialEvidence(item, path, options);
      const member = { course, meetDate, meetEndDate: meetDateEnd, metadata: meetMetadata };
      const rows = item.rows.map((entry) => ({
        course, gender: entry.gender, ageMin: entry.age_min, ageMax: entry.age_max,
        gradeMin: entry.grade_min ?? null, gradeMax: entry.grade_max ?? null,
        region: entry.region ?? null, eventCode: entry.event_code, timeMs: parseTime(entry.time),
      })).sort((a, b) => sortText(encode(a), encode(b)));
      group.parts.push({ member, evidence, rows });
      groups.set(key, group);
    }
  }
  if (!groups.size) throw new Error("Specify at least one verified standards catalog.");
  return [...groups.entries()].sort(([a], [b]) => sortText(a, b)).map(([, group]) => ({
    ...group, parts: group.parts.sort((a, b) => sortText(a.member.course, b.member.course)),
  }));
}

export async function prepareExpansionSnapshot(groups) {
  const db = await createExpansionDatabase();
  try {
    const api = revisionServiceFor(db);
    for (const group of groups) {
      const payload = prepareRevisionInput(group);
      const candidate = await api.stageStandardRevision({ ...payload, edition: group.identity, expectedVersion: 0 });
      await api.publishStandardRevision({
        editionId: candidate.editionId, revisionId: candidate.id, expectedVersion: 0, mode: "manual", attested: true,
        actor: payload.actor, reason: payload.reason,
      });
    }
    const tables = ["standard_editions", "standard_revisions", "standard_revision_actions"];
    const snapshot = await db.query(`SELECT ${tables.map((name) => `(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ${name} t) AS ${name}`).join(", ")}`);
    return snapshot.rows[0];
  } finally {
    await db.close();
  }
}

export async function createExpansionDatabase() {
  const db = await PGlite.create();
  try {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
    for (const { tag } of journal.entries) {
      await db.exec(readFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8"));
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export function revisionServiceFor(db) {
  const query = db.query.bind(db);
  return createStandardRevisionService({ query, connect: async () => ({ query, release() {} }) });
}

export function prepareRevisionInput(group, reasonPrefix = "公式資料の照合済み新規取込") {
  const reason = `${reasonPrefix} ${sha256(encode(group))}`;
  const recordedAt = new Date().toISOString();
  const bySource = new Map();
  const rows = [];
  for (const part of group.parts) {
    const key = encode(part.evidence);
    const evidence = bySource.get(key) ?? { id: randomUUID(), ...part.evidence, recordedAt };
    bySource.set(key, evidence);
    rows.push(...part.rows.map((entry) => ({ ...entry, sourceId: evidence.id })));
  }
  return { origin: "manual", actor, reason, effectiveOn: group.effectiveOn,
    members: group.parts.map((part) => part.member), rows, evidence: [...bySource.values()] };
}

// Encode the generated payload so source punctuation and SQL delimiters remain data.
export function snapshotExpression(snapshot) {
  return `convert_from(decode('${Buffer.from(encode(snapshot)).toString("base64")}', 'base64'), 'UTF8')::jsonb`;
}

const sameBucket = `e.level = wanted.level AND e.season = wanted.season AND e.name = wanted.name
    AND coalesce(e.district, CASE WHEN e.level = 'kyushu' THEN 'kyushu' END)
      IS NOT DISTINCT FROM wanted.district`;

export function expansionApplySql(snapshot) {
  // New editions contain only added records, which are already included in the revision.
  const packedSnapshot = { ...snapshot, standard_revisions: snapshot.standard_revisions.map((revision) => ({
    ...revision, changes: { ...revision.changes, added: [] },
  })) };
  return `-- Add verified editions to the versioned standards database. The entire DO statement is atomic.
DO $apply$
DECLARE
  batch jsonb := ${snapshotExpression(packedSnapshot)};
  wanted standard_editions;
  revision standard_revisions;
  action_row standard_revision_actions;
  existing standard_editions;
  existing_count integer;
  added integer := 0;
  skipped integer := 0;
BEGIN
  LOCK TABLE standard_editions IN SHARE ROW EXCLUSIVE MODE;
  FOR wanted IN SELECT * FROM jsonb_populate_recordset(NULL::standard_editions, batch->'standard_editions') LOOP
    SELECT * INTO STRICT revision FROM jsonb_populate_recordset(NULL::standard_revisions, batch->'standard_revisions') r
      WHERE r.edition_id = wanted.id;
    SELECT * INTO STRICT action_row FROM jsonb_populate_recordset(NULL::standard_revision_actions, batch->'standard_revision_actions') a
      WHERE a.edition_id = wanted.id;
    SELECT count(*) INTO existing_count FROM standard_editions e WHERE ${sameBucket};
    IF existing_count > 0 THEN
      SELECT * INTO existing FROM standard_editions e WHERE ${sameBucket} LIMIT 1;
      IF existing_count = 1 AND existing.identity_key = wanted.identity_key AND EXISTS (
        SELECT FROM standard_revisions r JOIN standard_revision_actions a
          ON a.target_revision_id = r.id AND a.edition_id = r.edition_id
        WHERE r.edition_id = existing.id AND r.content_hash = revision.content_hash
          AND a.version = 1 AND a.action = 'publish' AND a.actor = action_row.actor AND a.reason = action_row.reason
      ) THEN
        skipped := skipped + 1;
        CONTINUE;
      END IF;
      RAISE EXCEPTION 'Existing standards edition conflicts: % (% / %)', wanted.name, wanted.season, wanted.district;
    END IF;
    INSERT INTO standard_editions (id, level, season, name, venue, district, identity_key, updated_at)
      VALUES (wanted.id, wanted.level, wanted.season, wanted.name, wanted.venue, wanted.district, wanted.identity_key, wanted.updated_at);
    INSERT INTO standard_revisions (id, edition_id, base_version, base_revision_id, status, origin, actor, reason, effective_on,
      members, records, evidence, public_evidence, changes, content_hash, source_hashes, created_at)
      VALUES (revision.id, revision.edition_id, revision.base_version, revision.base_revision_id, revision.status, revision.origin,
      revision.actor, revision.reason, revision.effective_on, revision.members, revision.records, revision.evidence,
      revision.public_evidence, jsonb_set(revision.changes, '{added}', revision.records), revision.content_hash,
      revision.source_hashes, revision.created_at);
    UPDATE standard_editions SET active_revision_id = wanted.active_revision_id,
      display_revision_id = wanted.display_revision_id, version = wanted.version WHERE id = wanted.id;
    INSERT INTO standard_revision_actions (id, edition_id, old_revision_id, new_revision_id, target_revision_id,
      version, action, actor, reason, scopes, created_at)
      VALUES (action_row.id, action_row.edition_id, action_row.old_revision_id, action_row.new_revision_id,
      action_row.target_revision_id, action_row.version, action_row.action, action_row.actor, action_row.reason,
      action_row.scopes, action_row.created_at);
    IF (SELECT count(*) FROM published_meets WHERE edition_id = wanted.id AND revision_id = revision.id)
      <> jsonb_array_length(revision.members) OR (
      SELECT count(*) FROM published_standards s JOIN published_meets m
        ON m.id = s.meet_id AND m.revision_id = s.revision_id
      WHERE m.edition_id = wanted.id AND s.revision_id = revision.id AND s.time_ms IS NOT NULL
    ) <> jsonb_array_length(revision.records) THEN
      RAISE EXCEPTION 'Published view does not expose the expected edition, courses and rows: %', wanted.name;
    END IF;
    added := added + 1;
  END LOOP;
  RAISE NOTICE 'New editions: %, previously applied editions: %', added, skipped;
END $apply$;
`;
}

export function expansionVerifySql(snapshot) {
  const expected = snapshot.standard_editions.map((edition) => {
    const revision = snapshot.standard_revisions.find((item) => item.edition_id === edition.id);
    const action = snapshot.standard_revision_actions.find((item) => item.edition_id === edition.id);
    return {
      level: edition.level, season: edition.season, name: edition.name, district: edition.district,
      identity_key: edition.identity_key, reason: action.reason, content_hash: revision.content_hash,
      effective_on: revision.effective_on,
      rows: revision.records.map(({ course, gender, ageMin, ageMax, gradeMin, gradeMax, region, eventCode, timeMs }) =>
        [course, gender, ageMin, ageMax, gradeMin, gradeMax, region, eventCode, timeMs]),
      sources: revision.public_evidence.map(({ title, url, pages, sha256, kind }) => [title, url, pages, sha256, kind]),
      members: revision.members.map(({ course, meetDate, meetEndDate, metadata }) => [course, meetDate, meetEndDate, metadata]),
    };
  });
  return `-- Before application, each row should be ready or verified. After application, each row must be verified.
WITH expected AS (
  SELECT * FROM jsonb_to_recordset(${snapshotExpression(expected)}) AS wanted(
    level standard_level, season integer, name text, district text, identity_key text, reason text,
    content_hash text, effective_on date, rows jsonb, sources jsonb, members jsonb
  )
), linked AS (
  SELECT wanted.*, matches.edition_count, matches.edition_id, matches.active_revision_id, matches.display_revision_id,
    matches.identity_key AS stored_identity, matches.held, r.id AS original_revision_id, r.effective_on AS stored_effective_on,
    r.public_evidence, r.status AS original_status
  FROM expected wanted
  CROSS JOIN LATERAL (
    SELECT count(*) OVER () AS edition_count, e.id AS edition_id, e.active_revision_id, e.display_revision_id,
      e.identity_key, e.held FROM standard_editions e WHERE ${sameBucket}
    UNION ALL
    SELECT 0, NULL, NULL, NULL, NULL, NULL
    ORDER BY edition_count DESC LIMIT 1
  ) matches
  LEFT JOIN standard_revision_actions a ON a.edition_id = matches.edition_id
    AND a.version = 1 AND a.action = 'publish' AND a.actor = '${actor}' AND a.reason = wanted.reason
  LEFT JOIN standard_revisions r ON r.edition_id = a.edition_id AND r.id = a.target_revision_id AND r.content_hash = wanted.content_hash
), compared AS (
  SELECT l.*,
    (SELECT count(*) FROM published_standards s INNER JOIN published_meets m ON m.id = s.meet_id AND m.revision_id = s.revision_id
      WHERE m.edition_id = l.edition_id) AS row_count,
    EXISTS (
      (SELECT value FROM jsonb_array_elements(l.rows)
      EXCEPT ALL SELECT jsonb_build_array(m.course, s.gender, s.age_min, s.age_max, s.grade_min, s.grade_max, s.region, s.event_code, s.time_ms)
      FROM published_standards s INNER JOIN published_meets m ON m.id = s.meet_id AND m.revision_id = s.revision_id WHERE m.edition_id = l.edition_id)
      UNION ALL
      (SELECT jsonb_build_array(m.course, s.gender, s.age_min, s.age_max, s.grade_min, s.grade_max, s.region, s.event_code, s.time_ms)
      FROM published_standards s INNER JOIN published_meets m ON m.id = s.meet_id AND m.revision_id = s.revision_id WHERE m.edition_id = l.edition_id
      EXCEPT ALL SELECT value FROM jsonb_array_elements(l.rows))
    ) AS rows_differ,
    (SELECT coalesce(jsonb_agg(jsonb_build_array(s->'title', s->'url', s->'pages', s->'sha256', s->'kind') ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(l.public_evidence) WITH ORDINALITY AS evidence(s, n)
      WHERE s->>'verifiedAt' IS NOT NULL) AS published_sources,
    (SELECT coalesce(jsonb_agg(jsonb_build_array(m.course, m.meet_date, m.meet_end_date, m.metadata_json) ORDER BY m.course::text), '[]'::jsonb)
      FROM published_meets m WHERE m.edition_id = l.edition_id) AS published_members
  FROM linked l
)
SELECT level, season, name, district, edition_id, original_revision_id, row_count, jsonb_array_length(rows) AS expected_rows,
  CASE WHEN edition_count = 0 THEN 'ready'
    WHEN edition_count <> 1 OR stored_identity <> identity_key OR original_revision_id IS NULL THEN 'collision'
    WHEN held OR original_status <> 'published' OR active_revision_id IS DISTINCT FROM original_revision_id
      OR display_revision_id IS DISTINCT FROM original_revision_id THEN 'current_changed'
    WHEN rows_differ OR published_sources <> sources OR published_members <> members
      OR stored_effective_on IS DISTINCT FROM effective_on THEN 'different'
    ELSE 'verified' END AS status
FROM compared ORDER BY level, season, district, name;
`;
}

const isEntryPoint = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntryPoint) {
  const [mode, ...args] = process.argv.slice(2);
  const catalogs = [];
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--reference-only") options.referenceOnly = true;
    else if (arg === "--original-dir" && args[index + 1]) options.originalDirectory = args[++index];
    else if (arg.startsWith("--")) throw new Error(`Unknown or incomplete option: ${arg}`);
    else catalogs.push(arg);
  }
  if (!["--apply", "--verify"].includes(mode) || !catalogs.length) {
    console.error("Usage: node scripts/prepare-standards-expansion.mjs --apply|--verify [--original-dir DIR] [--reference-only] VERIFIED_CATALOG.json [VERIFIED_CATALOG.json ...]");
    process.exitCode = 1;
  } else {
    const snapshot = await prepareExpansionSnapshot(readExpansionCatalogs(catalogs, options));
    process.stdout.write(mode === "--apply" ? expansionApplySql(snapshot) : expansionVerifySql(snapshot));
  }
}
