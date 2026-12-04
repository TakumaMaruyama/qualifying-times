import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { officialClassSchema, officialScopeSchema, validScope } from "./official-class-schema.mjs";

const courses = z.enum(["SCM", "LCM", "ANY"]);
const levels = z.enum(["national", "kyushu", "kagoshima"]);
const districts = z.enum(["hokkaido", "tohoku", "kanto", "hokuriku", "shinetsu", "tokai", "kinki", "chugoku", "shikoku", "kyushu"]);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const uuid = z.uuid();
const shortText = z.string().trim().min(1).max(1000);
const actorAndReason = z.object({ actor: shortText, reason: shortText });
const scopeSchema = officialScopeSchema.extend({ course: courses });
const rowSchema = scopeSchema.extend({
  id: uuid.optional(), sourceId: uuid.nullish(),
  timeMs: z.number().int().positive().max(2147483647),
});
const officialClassesSchema = z.array(officialClassSchema).max(10000);
const termsSchema = z.object({
  kind: z.enum(["open", "selection", "development"]).optional(),
  requiresEligibilityCheck: z.literal(true).optional(),
  bothCourses: z.literal(true).optional(),
  eligibilityPeriod: z.object({ start: z.iso.date(), end: z.iso.date() }).strict()
    .refine(({ start, end }) => start <= end, "適用終了日は開始日以降の日付を指定してください。").optional(),
  round: shortText.optional(),
  tie: z.enum(["allowed", "not_allowed", "unknown"]).optional(),
  eligibility: z.string().trim().min(1).max(10000).optional(),
  selection: z.string().trim().min(1).max(10000).optional(),
  qualificationYear: z.number().int().min(1900).max(3000).optional(),
  sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
}).strict();
const memberSchema = z.object({
  id: uuid.optional(), course: courses, meetDate: z.iso.date().nullish(),
  meetEndDate: z.iso.date().nullish(), metadata: z.record(z.string(), z.unknown()).nullish(),
});
const evidenceSchema = z.object({
  id: uuid.optional(), title: shortText, url: z.url().nullish(),
  observedAt: z.iso.datetime({ offset: true }).nullish(), sha256: sha256.nullish(),
  recordedAt: z.iso.datetime({ offset: true }).nullish(),
  kind: z.enum(["monitor_original", "manual_original", "manual_reference", "manual_transcription"]).optional(),
  pages: z.array(z.number().int().nonnegative()).nullish(), mediaType: z.string().max(100).optional(),
  bodyBase64: z.string().min(1).max(16_000_000).optional(),
  verification: z.record(z.string(), z.unknown()).optional(),
});
const editionInputSchema = z.object({
  level: levels, season: z.number().int().min(1900).max(3000), name: shortText,
  venue: shortText.nullish(), district: districts.nullish(),
  round: shortText.nullish(),
});
const changeSchema = actorAndReason.extend({
  editionId: uuid, expectedVersion: z.number().int().nonnegative(),
});
const revisionActionSchema = changeSchema.extend({ revisionId: uuid });
const stageSchema = z.union([
  changeSchema.extend({ edition: z.never().optional() }),
  changeSchema.omit({ editionId: true }).extend({ edition: editionInputSchema }),
]).and(z.object({
  origin: z.enum(["manual", "monitor"]),
  effectiveOn: z.iso.date().nullish(),
  rows: z.array(rowSchema).max(10000),
  members: z.array(memberSchema).optional(),
  evidence: z.array(evidenceSchema).max(30),
}));

const editionProjection = `
  e.id, e.level, e.season, e.name, e.venue, e.district, e.identity_key AS "identityKey",
  e.version, e.active_revision_id AS "activeRevisionId", e.display_revision_id AS "displayRevisionId",
  e.held, e.hold_reason AS "holdReason", e.hold_scopes AS "holdScopes", e.updated_at AS "updatedAt",
  (SELECT min(m->'metadata'->'standardTerms'->>'round') FROM jsonb_array_elements(COALESCE(
    (SELECT members FROM standard_revisions WHERE id = e.display_revision_id),
    (SELECT members FROM standard_revisions WHERE edition_id = e.id AND status = 'candidate'
      ORDER BY created_at DESC, id LIMIT 1)
  )) m) AS round,
  COALESCE((SELECT array_agg(m->>'course' ORDER BY m->>'course') FROM jsonb_array_elements(COALESCE(
    (SELECT members FROM standard_revisions WHERE id = e.display_revision_id),
    (SELECT members FROM standard_revisions WHERE edition_id = e.id AND status = 'candidate'
      ORDER BY created_at DESC, id LIMIT 1)
  )) m), '{}'::text[]) AS courses
`;
const revisionProjection = `
  id, edition_id AS "editionId", base_version AS "baseVersion", base_revision_id AS "baseRevisionId",
  status, origin, actor, reason, created_at AS "createdAt", effective_on::text AS "effectiveOn",
  records AS rows, members, evidence, changes AS diff, content_hash AS "contentHash",
  source_hashes AS "sourceHashes"
`;

export class RevisionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RevisionError";
    this.code = code;
  }
}

function validate(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RevisionError("invalid", parsed.error.issues.map((issue) =>
      `${issue.path.join(".") || "input"}: ${issue.message}`).join(", "));
  }
  return parsed.data;
}

function rowScope(row) {
  return {
    course: row.course, region: row.region ?? null, gender: row.gender,
    ageMin: row.ageMin, ageMax: row.ageMax, gradeMin: row.gradeMin ?? null,
    gradeMax: row.gradeMax ?? null, eventCode: row.eventCode,
  };
}

function scopeKey(row) {
  return JSON.stringify(rowScope(row));
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sameHashes(left, right) {
  return left.length > 0 && left.length === right.length && left.every((hash) => right.includes(hash));
}

function normalizedTerms(metadata) {
  const terms = metadata?.standardTerms;
  if (!terms || typeof terms !== "object") return null;
  return Object.fromEntries(Object.entries(terms).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizedOfficialClasses(metadata) {
  const entries = metadata?.officialClasses;
  if (!Array.isArray(entries) || !entries.length) return null;
  const serialized = entries.flatMap((entry) => {
    const result = officialClassSchema.safeParse(entry);
    return result.success ? [JSON.stringify(Object.fromEntries(Object.entries(result.data).sort()))] : [];
  }).sort();
  return serialized.length ? serialized.map((entry) => JSON.parse(entry)) : null;
}

function contentHash(rows, members, effectiveOn) {
  const officialClasses = members.flatMap(({ course, metadata }) => {
    const entries = normalizedOfficialClasses(metadata);
    return entries ? [[course, entries]] : [];
  }).sort();
  return digest(JSON.stringify([
    rows.map((row) => [scopeKey(row), row.timeMs]).sort(),
    members.map((member) => [member.course, normalizedTerms(member.metadata)]).sort(),
    effectiveOn,
    ...(officialClasses.length ? [officialClasses] : []),
  ]));
}

export function compareStandardRows(before, after, beforeMembers = [], afterMembers = []) {
  const oldRows = new Map(before.map((row) => [scopeKey(row), row]));
  const newRows = new Map(after.map((row) => [scopeKey(row), row]));
  return {
    added: after.filter((row) => !oldRows.has(scopeKey(row))),
    removed: before.filter((row) => !newRows.has(scopeKey(row))),
    changed: after.flatMap((row) => {
      const previous = oldRows.get(scopeKey(row));
      return previous && previous.timeMs !== row.timeMs ? [{ before: previous, after: row }] : [];
    }),
    termsChanged: [...new Set([...beforeMembers, ...afterMembers].map((member) => member.course))].flatMap((course) => {
      const oldMetadata = beforeMembers.find((member) => member.course === course)?.metadata;
      const newMetadata = afterMembers.find((member) => member.course === course)?.metadata;
      const oldTerms = normalizedTerms(oldMetadata);
      const newTerms = normalizedTerms(newMetadata);
      const oldClasses = normalizedOfficialClasses(oldMetadata);
      const newClasses = normalizedOfficialClasses(newMetadata);
      const classesChanged = JSON.stringify(oldClasses) !== JSON.stringify(newClasses);
      if (!classesChanged && JSON.stringify(oldTerms) === JSON.stringify(newTerms)) return [];
      return [{ course, before: oldTerms, after: newTerms,
        ...(classesChanged ? { officialClasses: { before: oldClasses ?? [], after: newClasses ?? [] } } : {}),
      }];
    }),
  };
}

function dateToString(value) {
  return value instanceof Date ? value.toISOString() : value;
}

function fromDb(row) {
  return row ? { ...row, updatedAt: dateToString(row.updatedAt) } : null;
}

function revisionFromDb(row) {
  return row ? { ...row, createdAt: dateToString(row.createdAt) } : null;
}

const japanDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" });

async function transaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function readEdition(db, editionId, lock = false) {
  const { rows } = await db.query(`SELECT ${editionProjection} FROM standard_editions e WHERE e.id = $1 ${lock ? "FOR UPDATE OF e" : ""}`, [editionId]);
  return fromDb(rows[0]);
}

async function readRevision(db, editionId, revisionId) {
  if (revisionId === null) return null;
  const { rows: [row] } = await db.query(
    `SELECT ${revisionProjection} FROM standard_revisions WHERE edition_id = $1 AND id = $2`,
    [editionId, revisionId],
  );
  return revisionFromDb(row);
}

async function checkedEdition(db, input) {
  const edition = await readEdition(db, input.editionId, true);
  if (!edition) throw new RevisionError("not_found", "大会版が見つかりません。");
  if (edition.version !== input.expectedVersion) {
    throw new RevisionError("conflict", "大会版が更新されました。画面を再読込して差分を確認してください。");
  }
  return edition;
}

async function checkedRevision(db, input) {
  const revision = await readRevision(db, input.editionId, input.revisionId);
  if (!revision) throw new RevisionError("not_found", "変更版が見つかりません。");
  return revision;
}

async function createEdition(db, input) {
  const venue = input.venue ?? null;
  const district = input.district ?? null;
  if (district && input.level !== "kyushu") {
    throw new RevisionError("invalid", "地区は地区大会に指定してください。");
  }
  // Unknown locations must be resolved explicitly on subsequent imports.
  const identityKey = JSON.stringify([input.level, input.season, input.name, district, venue, input.round ?? null]);
  const { rows: [created] } = await db.query(`
    INSERT INTO standard_editions (level, season, name, district, venue, identity_key)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (identity_key) DO NOTHING RETURNING id
  `, [input.level, input.season, input.name, district, venue, identityKey]);
  if (!created) throw new RevisionError("conflict", "大会版が既に存在します。大会版を選択し直してください。");
  return readEdition(db, created.id, true);
}

function normalizeRows(input, prior, members, sourceId) {
  const previous = new Map(prior.map((row) => [scopeKey(row), row]));
  const membership = new Map(members.map((member) => [member.course, member]));
  const keys = new Set();
  const ids = new Set();
  const now = new Date().toISOString();
  const normalized = input.map((row) => {
    const scope = rowScope(row);
    const key = scopeKey(scope);
    const old = previous.get(key);
    const member = membership.get(row.course);
    const id = row.id ?? old?.id ?? randomUUID();
    if (!member || !validScope(scope) || ids.has(id) || keys.has(key)) {
      throw new RevisionError("invalid", "標準記録の適用範囲、重複、または水路を確認してください。");
    }
    // The backfill preserves historical precision exactly. New values always use 10 ms.
    if (row.timeMs % 10 !== 0 && old?.timeMs !== row.timeMs) {
      throw new RevisionError("invalid", "標準記録は100分の1秒単位で指定してください。");
    }
    keys.add(key);
    ids.add(id);
    return {
      ...scope, id, meetId: member.id, timeMs: row.timeMs,
      sourceId: row.sourceId !== undefined ? row.sourceId : sourceId ?? old?.sourceId ?? null,
      createdAt: old?.createdAt ?? now, updatedAt: old?.timeMs === row.timeMs ? old.updatedAt : now,
    };
  });
  return normalized;
}

function verifyEvidence(evidence, origin) {
  return evidence.map((source) => {
    if (source.url && !["https:", "http:"].includes(new URL(source.url).protocol)) {
      throw new RevisionError("invalid", "原本のURLにはHTTPまたはHTTPSを指定してください。");
    }
    const body = source.bodyBase64 ? Buffer.from(source.bodyBase64, "base64") : null;
    if (source.bodyBase64 && (body.toString("base64") !== source.bodyBase64 || !source.sha256
      || digest(body) !== source.sha256 || (!source.observedAt && !source.recordedAt))) {
      throw new RevisionError("invalid", "原本データのハッシュまたは取得日時が一致しません。");
    }
    const kind = source.kind ?? (origin === "monitor" ? "monitor_original"
      : source.verification?.kind === "manual_transcription" ? "manual_transcription"
      : source.bodyBase64 ? "manual_original" : "manual_reference");
    if ((origin === "monitor") !== (kind === "monitor_original")) {
      throw new RevisionError("invalid", "原本の登録方法を確認してください。");
    }
    return { ...source, id: source.id ?? randomUUID(), kind, inherited: false };
  });
}

function publicSource(source) {
  return { title: source.title, url: source.url ?? null, pages: source.pages ?? null,
    observedAt: source.observedAt ?? null, sha256: source.sha256 ?? null,
    recordedAt: source.recordedAt ?? null, confirmedOn: source.confirmedOn ?? null,
    verifiedAt: source.verifiedAt ?? null, kind: source.kind,
  };
}

export function isOfficialRevisionEvidence(source) {
  return source.kind !== "manual_transcription" && source.verification?.kind !== "manual_transcription"
    && Boolean(source.url || source.bodyBase64);
}

function publicEvidenceList(evidence) {
  return evidence.filter((source) =>
    source.kind !== "manual_transcription" && source.verification?.kind !== "manual_transcription").map(publicSource);
}

function makeMembers(candidates, prior, rows) {
  const members = new Map(prior.map((member) => [member.course, member]));
  const now = new Date().toISOString();
  const suppliedCourses = new Set();
  for (const member of candidates) {
    const old = members.get(member.course);
    const meetDate = member.meetDate === undefined ? old?.meetDate ?? null : member.meetDate;
    const meetEndDate = member.meetEndDate === undefined ? old?.meetEndDate ?? null : member.meetEndDate;
    const metadata = member.metadata === null ? null
      : member.metadata === undefined ? old?.metadata ?? null
      : { ...old?.metadata, ...member.metadata };
    if (metadata?.standardTerms != null) metadata.standardTerms = validate(termsSchema, metadata.standardTerms);
    if (suppliedCourses.has(member.course) || (meetEndDate && (!meetDate || meetEndDate < meetDate))) {
      throw new RevisionError("invalid", "大会日程または水路の重複を確認してください。");
    }
    suppliedCourses.add(member.course);
    members.set(member.course, {
      id: old?.id ?? member.id ?? randomUUID(), course: member.course,
      meetDate, meetEndDate, metadata, createdAt: old?.createdAt ?? now, updatedAt: now,
    });
  }
  for (const { course } of rows) {
    if (!members.has(course)) members.set(course, { id: randomUUID(), course, createdAt: now, updatedAt: now });
  }
  if (members.size === 0) throw new RevisionError("invalid", "対象水路が必要です。");
  return [...members.values()];
}

function checkRound(members, expectedRound) {
  const rounds = new Set(members.flatMap((member) => {
    const round = normalizedTerms(member.metadata)?.round;
    return round ? [round] : [];
  }));
  if (rounds.size > 1 || (expectedRound && !rounds.has(expectedRound))) {
    throw new RevisionError("invalid", "開催回が異なる資料は別の大会版として登録してください。");
  }
}

function validateMemberClasses(members, rows) {
  const nativeRows = new Set(rows.map(scopeKey));
  for (const member of members) {
    if (member.metadata?.officialClasses === undefined) continue;
    const entries = validate(officialClassesSchema, member.metadata.officialClasses);
    const scopes = new Set();
    for (const entry of entries) {
      const key = scopeKey({ ...entry, course: member.course });
      const hasNativeRow = nativeRows.has(key);
      if (scopes.has(key) || (entry.timeMs === undefined && !hasNativeRow)
        || (entry.reference === "printed" && hasNativeRow)) {
        throw new RevisionError("invalid", "資料掲載値の範囲が重複しているか、注記の対象となる標準記録がありません。");
      }
      scopes.add(key);
    }
    member.metadata = { ...member.metadata, officialClasses: entries };
  }
}

async function rejectReentry(db, editionId, rowHash, hashes, automatic) {
  const { rows: previous } = await db.query(`
    SELECT status, content_hash, source_hashes, effective_on::text AS effective_on,
      CASE WHEN content_hash IS NULL THEN records END AS records,
      CASE WHEN content_hash IS NULL THEN members END AS members
    FROM standard_revisions WHERE edition_id = $1
      AND (status = 'withdrawn' OR ($2 AND status = 'published'))
  `, [editionId, automatic]);
  for (const prior of previous) {
    if (sameHashes(hashes, prior.source_hashes)
      || rowHash === (prior.content_hash ?? contentHash(prior.records, prior.members, prior.effective_on))) {
      const withdrawn = prior.status === "withdrawn";
      throw new RevisionError(withdrawn ? "withdrawn" : "already_seen",
        withdrawn ? "取下げ済みの内容または原本は再使用できません。" : "この内容または原本は公開履歴に登録されています。");
    }
  }
}

async function writeAction(db, edition, input, values) {
  const result = { ...edition, ...values, version: edition.version + 1 };
  const scopes = result.holdScopes === null ? null : JSON.stringify(result.holdScopes);
  await db.query(`
    UPDATE standard_editions SET active_revision_id=$2, display_revision_id=$3, held=$4,
      hold_reason=$5, hold_scopes=$6::jsonb, version=$7, updated_at=now()
    WHERE id=$1
  `, [edition.id, result.activeRevisionId, result.displayRevisionId, result.held,
    result.holdReason, scopes, result.version]);
  await db.query(`
    INSERT INTO standard_revision_actions (
      edition_id, old_revision_id, new_revision_id, target_revision_id, version, action, actor, reason, scopes
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
  `, [edition.id, edition.activeRevisionId, result.activeRevisionId, input.revisionId ?? null,
    result.version, values.action, input.actor, input.reason, scopes]);
  return readEdition(db, edition.id);
}

export function createStandardRevisionService(pool) {
  async function listStandardEditions() {
    const { rows } = await pool.query(`SELECT ${editionProjection} FROM standard_editions e
      ORDER BY e.season DESC, e.level, e.district, e.name, e.venue, e.id`);
    return rows.map(fromDb);
  }

  async function getRevisionState(editionId) {
    return readEdition(pool, validate(uuid, editionId));
  }

  async function findStandardEdition(filter) {
    const input = validate(editionInputSchema.extend({
      course: courses.optional(), courses: z.array(courses).min(1).optional(),
    }), filter);
    const requested = input.courses ?? (input.course ? [input.course] : []);
    const { rows } = await pool.query(`SELECT * FROM (
      SELECT ${editionProjection} FROM standard_editions e WHERE e.level=$1 AND e.season=$2 AND e.name=$3
      AND ($4::boolean = false OR e.venue IS NOT DISTINCT FROM $5)
      AND ($6::boolean = false OR COALESCE(e.district, CASE WHEN e.level = 'kyushu' THEN 'kyushu' END) IS NOT DISTINCT FROM $7)
    ) editions WHERE editions.courses @> $8::text[]
      AND ($9::boolean = false OR editions.round IS NOT DISTINCT FROM $10)
      ORDER BY editions.id LIMIT 2`,
    [input.level, input.season, input.name, input.venue !== undefined, input.venue ?? null,
      input.district !== undefined, input.district ?? null, requested, input.round !== undefined, input.round ?? null]);
    if (rows.length > 1) throw new RevisionError("ambiguous", "複数の大会版に該当します。会場または大会版IDを指定してください。");
    return fromDb(rows[0]);
  }

  async function listStandardRevisions(editionId) {
    const { rows } = await pool.query(`
      SELECT id, edition_id AS "editionId", base_version AS "baseVersion",
        base_revision_id AS "baseRevisionId", status, origin, actor, reason,
        effective_on::text AS "effectiveOn", created_at AS "createdAt",
        public_evidence AS evidence,
        jsonb_build_object('added', jsonb_array_length(changes->'added'),
          'removed', jsonb_array_length(changes->'removed'), 'changed', jsonb_array_length(changes->'changed'),
          'termsChanged', coalesce(jsonb_array_length(changes->'termsChanged'), 0)) AS counts
      FROM standard_revisions WHERE edition_id=$1 ORDER BY created_at DESC, id
    `, [validate(uuid, editionId)]);
    return rows.map(revisionFromDb);
  }

  async function getStandardRevision(editionId, revisionId) {
    return readRevision(pool, validate(uuid, editionId), validate(uuid, revisionId));
  }

  async function stageStandardRevision(value) {
    const input = validate(stageSchema, value);
    if (input.edition && (input.expectedVersion !== 0 || input.origin !== "manual")) {
      throw new RevisionError("invalid", "新規大会版は確認済みの手動取込から作成してください。");
    }
    const suppliedEvidence = verifyEvidence(input.evidence, input.origin);
    if (input.origin === "monitor" && (!suppliedEvidence.length || suppliedEvidence.some((source) =>
      !source.url?.startsWith("https://") || !source.bodyBase64 || !source.observedAt
      || !source.verification || typeof source.verification.passed !== "boolean"))) {
      throw new RevisionError("invalid", "監視候補には取得時の原本と検証結果が必要です。");
    }
    return transaction(pool, async (db) => {
      const edition = input.edition ? await createEdition(db, input.edition) : await checkedEdition(db, input);
      const active = await readRevision(db, edition.id, edition.activeRevisionId);
      const display = active ?? await readRevision(db, edition.id, edition.displayRevisionId);
      const members = makeMembers(input.members ?? [], display?.members ?? [], input.rows);
      checkRound(members, input.edition?.round ?? edition.round);
      const rows = normalizeRows(input.rows, active?.rows ?? [], members, suppliedEvidence.length === 1 ? suppliedEvidence[0].id : null);
      validateMemberClasses(members, rows);
      const retainedSourceIds = new Set(rows.map((row) => row.sourceId));
      const evidence = [...suppliedEvidence, ...(active?.evidence ?? []).filter((source) =>
        (suppliedEvidence.length === 0 || retainedSourceIds.has(source.id))
        && !suppliedEvidence.some((item) => item.id === source.id))
        .map((source) => ({ ...source, inherited: true }))];
      const knownEvidenceIds = new Set(evidence.map((source) => source.id));
      if (rows.some((row) => row.sourceId && !knownEvidenceIds.has(row.sourceId))) {
        throw new RevisionError("invalid", "標準記録が確認できない原本を参照しています。");
      }
      const hashes = [...new Set(suppliedEvidence.flatMap((source) => source.sha256 ? [source.sha256] : []))].sort();
      const rowHash = contentHash(rows, members, input.effectiveOn ?? null);
      await rejectReentry(db, edition.id, rowHash, hashes, input.origin === "monitor");
      const diff = compareStandardRows(active?.rows ?? [], rows, active?.members ?? [], members);
      const sameCandidate = await db.query(`
        SELECT id FROM standard_revisions WHERE edition_id=$1 AND base_version=$2 AND status='candidate'
          AND content_hash=$3 AND source_hashes=$4 AND origin=$5 AND effective_on IS NOT DISTINCT FROM $6::date
          AND ($5::text = 'monitor')
      `, [edition.id, edition.version, rowHash, hashes, input.origin, input.effectiveOn ?? null]);
      if (sameCandidate.rows[0]) return readRevision(db, edition.id, sameCandidate.rows[0].id);
      const { rows: [revision] } = await db.query(`
        INSERT INTO standard_revisions (
          edition_id, base_version, base_revision_id, status, origin, actor, reason, effective_on,
          members, records, evidence, public_evidence, changes, content_hash, source_hashes
        ) VALUES ($1,$2,$3,'candidate',$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14)
        RETURNING ${revisionProjection}
      `, [edition.id, edition.version, edition.activeRevisionId, input.origin, input.actor, input.reason,
        input.effectiveOn ?? null, JSON.stringify(members), JSON.stringify(rows), JSON.stringify(evidence),
        JSON.stringify(publicEvidenceList(evidence)),
        JSON.stringify(diff), rowHash, hashes]);
      return revisionFromDb(revision);
    });
  }

  async function publishStandardRevision(value) {
    const input = validate(revisionActionSchema.extend({
      mode: z.enum(["automatic", "manual"]).default("manual"),
      attested: z.boolean().optional(),
    }), value);
    return transaction(pool, async (db) => {
      const edition = await checkedEdition(db, input);
      const revision = await checkedRevision(db, input);
      let compatibleBase = revision.baseVersion === edition.version;
      if (!compatibleBase && input.mode === "manual" && revision.baseRevisionId === edition.activeRevisionId) {
        const { rows: [result] } = await db.query(`
          SELECT NOT EXISTS (
            SELECT 1 FROM standard_revision_actions WHERE edition_id=$1 AND version>$2
              AND action NOT IN ('hold', 'release_hold')
          ) AS compatible
        `, [edition.id, revision.baseVersion]);
        compatibleBase = result.compatible;
      }
      if (revision.status !== "candidate" || !compatibleBase) {
        throw new RevisionError("conflict", "この候補の公開起点が古いか、既に処理されています。");
      }
      if (revision.effectiveOn && revision.effectiveOn > japanDate.format(new Date())) {
        throw new RevisionError("not_effective", "適用日前のため、現行版を保持します。");
      }
      if (input.mode === "automatic") {
        const supplied = revision.evidence.filter((source) => revision.sourceHashes.includes(source.sha256));
        const requiredCourses = edition.courses;
        const requiresClassReview = revision.members.some(({ metadata }) => normalizedOfficialClasses(metadata))
          || revision.diff.termsChanged?.some(({ officialClasses }) => officialClasses);
        if (edition.held || !edition.activeRevisionId || revision.origin !== "monitor" || !supplied.length
          || requiresClassReview || !revision.rows.length || revision.rows.some((row) => row.timeMs % 10 !== 0)
          || supplied.some((source) => source.verification?.passed !== true)
          || requiredCourses.some((course) => !supplied.some((source) =>
            source.verification?.courses?.includes(course)))) {
          throw new RevisionError("unverified", "自動公開に必要な全水路の照合または公開状態を確認してください。");
        }
      } else {
        const { added, removed, changed, termsChanged } = revision.diff;
        if ((added.length || removed.length || changed.length || termsChanged?.length)
          && !revision.evidence.some((source) => !source.inherited && isOfficialRevisionEvidence(source))) {
          throw new RevisionError("unverified", "変更候補に対応する新しい原本または公式資料URLを追加してください。");
        }
      }
      await rejectReentry(db, edition.id, revision.contentHash, revision.sourceHashes, input.mode === "automatic");
      const verifiedAt = input.mode === "manual" && input.attested ? new Date().toISOString() : null;
      const evidence = revision.evidence.map((source) =>
        verifiedAt && !source.inherited && isOfficialRevisionEvidence(source) ? { ...source, verifiedAt } : source);
      await db.query(`
        UPDATE standard_revisions SET status='published', evidence=$2::jsonb, public_evidence=$3::jsonb
        WHERE id=$1
      `, [revision.id, JSON.stringify(evidence), JSON.stringify(publicEvidenceList(evidence))]);
      return writeAction(db, edition, input, {
        action: input.mode === "automatic" ? "auto_publish" : "publish",
        activeRevisionId: revision.id, displayRevisionId: revision.id,
      });
    });
  }

  async function holdStandardEdition(value) {
    const input = validate(changeSchema.extend({
      held: z.boolean(), holdScopes: z.array(scopeSchema).min(1).max(10000).nullish(),
    }), value);
    const requested = input.holdScopes?.map(rowScope) ?? null;
    if (requested?.some((scope) => !validScope(scope))) throw new RevisionError("invalid", "保留対象の条件を確認してください。");
    return transaction(pool, async (db) => {
      const edition = await checkedEdition(db, input);
      if (!edition.displayRevisionId || (!input.held && !edition.activeRevisionId)) {
        throw new RevisionError("conflict", "解除できる公開版がありません。");
      }
      const holdScopes = input.held && requested && (!edition.held || edition.holdScopes)
        ? [...new Map([...(edition.holdScopes ?? []), ...requested].map((scope) => [scopeKey(scope), scope])).values()]
        : null;
      return writeAction(db, edition, input, {
        action: input.held ? "hold" : "release_hold",
        held: input.held, holdReason: input.held ? input.reason : null, holdScopes,
      });
    });
  }

  async function withdrawStandardRevision(value) {
    const input = validate(revisionActionSchema, value);
    return transaction(pool, async (db) => {
      const edition = await checkedEdition(db, input);
      const revision = await checkedRevision(db, input);
      if (revision.status === "withdrawn") throw new RevisionError("withdrawn", "この版は既に取下げ済みです。");
      await db.query("UPDATE standard_revisions SET status='withdrawn' WHERE id=$1", [revision.id]);
      if (edition.activeRevisionId !== revision.id) {
        return writeAction(db, edition, input, { action: "withdraw" });
      }
      const { rows: [previous] } = await db.query(`
        SELECT r.id FROM standard_revision_actions a
        JOIN standard_revisions r ON r.id = a.new_revision_id
        WHERE a.edition_id=$1 AND r.status='published'
        ORDER BY a.version DESC LIMIT 1
      `, [edition.id]);
      return writeAction(db, edition, input, {
        action: "withdraw", activeRevisionId: previous?.id ?? null,
        displayRevisionId: previous?.id ?? revision.id,
        held: previous ? edition.held : true,
        holdReason: previous ? edition.holdReason : input.reason,
        holdScopes: previous ? edition.holdScopes : null,
      });
    });
  }

  async function rollbackStandardRevision(value) {
    const input = validate(revisionActionSchema, value);
    return transaction(pool, async (db) => {
      const edition = await checkedEdition(db, input);
      const revision = await checkedRevision(db, input);
      if (revision.status !== "published" || edition.activeRevisionId === revision.id) {
        throw new RevisionError("conflict", "差し戻し先には過去の有効な公開版を指定してください。");
      }
      return writeAction(db, edition, input, {
        action: "rollback", activeRevisionId: revision.id, displayRevisionId: revision.id,
      });
    });
  }

  return { listStandardEditions, getRevisionState, findStandardEdition, listStandardRevisions, getStandardRevision,
    stageStandardRevision, publishStandardRevision, holdStandardEdition, withdrawStandardRevision, rollbackStandardRevision };
}
