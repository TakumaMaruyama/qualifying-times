import { and, asc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { publishedMeets, publishedStandards, standardRevisions } from "@/db/schema";
import { getDistrict, isPrefectureCode } from "@/lib/affiliation";
import { normalizeCompareAges } from "@/lib/compare-age";
import {
  courseSchema,
  genderSchema,
  type Course,
  type Gender,
  type StandardLevel,
} from "@/lib/domain";
import { BadRequestError } from "@/lib/errors";
import { compareEventCode } from "@/lib/event";
import { formatAgeRange, resolveOfficialRows, scopeSchema, targetRange, upperAge, type StandardScope } from "@/lib/official-standards";
import { matchStandardApplicability, mostSpecificMatches } from "@/lib/standard-applicability";
import { safeSourceUrl, type PublicStandardTerms, type SearchEvidence, type SearchMeetResult } from "@/lib/standard-presentation";
import { formatTimeMs } from "@/lib/time";
import { getWeeklyMonitorHealth } from "@/lib/weekly-health";
import type { WeeklyMonitorHealth } from "@/lib/weekly-schedule";

export const searchRequestSchema = z.object({
  gender: genderSchema,
  course: courseSchema,
  season: z.number().int().min(1900).max(3000).nullable().optional().default(null),
  targetAges: z.array(z.number().int().min(9).max(17)).optional().default([]),
  compareAges: z.array(z.number().int().min(9).max(17)).optional().default([]),
  prefecture: z.string().refine(isPrefectureCode).nullable().optional(),
  grade: z.number().int().min(1).max(13).nullable().optional().default(null),
}).refine(
  (input) => input.grade === null || normalizeCompareAges([...input.targetAges, ...input.compareAges]).length === 1,
  "grade requires a single selected age.",
);

export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type { SearchMeetResult };

export type SearchResponse = {
  targetAges: number[];
  season: number | null;
  course: Course;
  gender: Gender;
  monitorHealth: WeeklyMonitorHealth;
  results: Record<StandardLevel, SearchMeetResult[]>;
};

export function validateSearchRequest(input: unknown): SearchRequest {
  const parsed = searchRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((issue) => issue.message).join(", "));
  }
  return parsed.data;
}

const evidenceSchema = z.array(z.object({
  title: z.string(),
  url: z.string().nullable().optional(),
  observedAt: z.string().nullable().optional(),
  recordedAt: z.string().nullable().optional(),
  confirmedOn: z.string().nullable().optional(),
  verifiedAt: z.string().nullable().optional(),
}));
const termsSchema = z.object({
  kind: z.enum(["open", "selection", "development"]).optional(),
  requiresEligibilityCheck: z.literal(true).optional(),
  bothCourses: z.literal(true).optional(),
  eligibilityPeriod: z.object({ start: z.iso.date(), end: z.iso.date() })
    .refine(({ start, end }) => start <= end).optional(),
  round: z.string().optional(),
  tie: z.enum(["allowed", "not_allowed", "unknown"]).optional(),
  eligibility: z.string().optional(),
  selection: z.string().optional(),
  qualificationYear: z.number().int().optional(),
  sourceUrl: z.string().optional(),
});

// These national series exist in both the original catalog and the verified expansion.
const NATIONAL_LEGACY_SERIES = [
  "日本選手権",
  "日本選手権（ジュニア特例枠）※高校生以下",
  "ジャパンオープン",
  "全国JOCジュニアオリンピックカップ夏季水泳競技大会",
  "全国JOCジュニアオリンピックカップ春季水泳競技大会",
];
type Cell = Pick<SearchMeetResult["items"][number], "event_code" | "age">;
type MatchedCell = Cell & NonNullable<ReturnType<typeof matchStandardApplicability>> & {
  time: string | null;
  held: boolean;
  ageRange?: string;
};

function toPublicEvidence(value: unknown): SearchEvidence[] {
  const parsed = evidenceSchema.safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.map((evidence) => ({
    title: evidence.title,
    url: safeSourceUrl(evidence.url) ?? null,
    observedAt: evidence.observedAt ?? null,
    recordedAt: evidence.recordedAt,
    confirmedOn: evidence.confirmedOn,
    verifiedAt: evidence.verifiedAt,
  }));
}

function latestConfirmation(evidence: SearchEvidence[]): string | null {
  const latest = evidence
    .flatMap(({ confirmedOn, verifiedAt }) => [confirmedOn, verifiedAt])
    .filter((date): date is string => typeof date === "string" && Number.isFinite(Date.parse(date)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return latest ?? null;
}

function toPublicTerms(metadata: unknown): PublicStandardTerms | null {
  if (typeof metadata !== "object" || !metadata || !("standardTerms" in metadata)) return null;
  const parsed = termsSchema.safeParse(metadata.standardTerms);
  return parsed.success ? { ...parsed.data, sourceUrl: safeSourceUrl(parsed.data.sourceUrl) } : null;
}

async function getEditionMonitorStatus(editionIds: string[]) {
  if (!editionIds.length) return new Map<string, NonNullable<SearchMeetResult["monitoring"]>>();
  const ids = sql.join(editionIds.map((id) => sql`${id}::uuid`), sql`, `);
  const { rows } = await db.execute<{ edition_id: string; last_success: Date | string; unavailable: boolean }>(sql`
    select linked.edition_id, max(linked.finished_at) as last_success,
      bool_or(latest.status = 'failed') as unavailable
    from (
      select distinct on (edition_id, source_id) source_id, edition_id, finished_at
      from standard_monitor_checks
      where successful_fetch and finished_at is not null and edition_id in (${ids})
      order by edition_id, source_id, finished_at desc, id
    ) linked
    cross join lateral (
      select status, edition_id from standard_monitor_checks
      where source_id = linked.source_id and finished_at is not null
      order by finished_at desc, id limit 1
    ) latest
    where latest.edition_id = linked.edition_id or (
      latest.status = 'failed' and not exists (
        select 1 from standard_monitor_checks newer
        where newer.source_id = linked.source_id and newer.edition_id <> linked.edition_id
          and newer.successful_fetch and newer.finished_at > linked.finished_at
      )
    )
    group by linked.edition_id
  `);
  return new Map(rows.map((row) => [row.edition_id, {
    last_success_at: new Date(row.last_success).toISOString(), unavailable: row.unavailable,
  }]));
}

function resolveSearchCourses(course: Course): Course[] {
  return course === "ANY" ? ["SCM", "LCM", "ANY"] : [course, "ANY"];
}

function appliesToCourse(scope: Course, displayed: Course, requested: Course) {
  return scope === "ANY" || scope === displayed || (displayed === "ANY" && (requested === "ANY" || requested === scope));
}

function getMatchForCell(
  items: MatchedCell[],
  cell: Cell,
  scope: StandardScope,
  input: SearchRequest,
  timeMs: number | null,
  held: boolean,
  review: boolean,
) {
  const age = targetRange(cell.age);
  const ageMax = upperAge(scope.ageMax);
  if (scope.gender !== input.gender || scope.ageMin > age.max || ageMax < age.min) return;
  const match = matchStandardApplicability(scope, input.prefecture, input.grade);
  if (!match) return;
  const partial = scope.ageMin > age.min || ageMax < age.max;
  items.push({
    ...cell,
    ...match,
    review: match.review || review || partial,
    ageRange: partial ? formatAgeRange(scope.ageMin, scope.ageMax) : undefined,
    time: !held && timeMs !== null ? formatTimeMs(timeMs) : null,
    held,
  });
}

function resolveCell(matches: MatchedCell[]): SearchMeetResult["items"][number] {
  const { event_code, age } = matches[0];
  // A matching hold still applies when another edition provides a narrower rule.
  if (matches.some((match) => match.held)) return { event_code, age, time: null, status: "held" };
  const applicable = mostSpecificMatches(matches);
  const times = new Set(applicable.map((match) => match.time));
  if (applicable.some((match) => match.review) || times.size !== 1 || applicable[0].time === null) {
    const ageRanges = new Set(applicable.map((match) => match.ageRange));
    return { event_code, age, time: null, status: "review", age_range: ageRanges.size === 1 ? applicable[0].ageRange : undefined };
  }
  return { event_code, age, time: applicable[0].time };
}

export async function searchStandards(input: SearchRequest): Promise<SearchResponse> {
  const targetAges = normalizeCompareAges([...input.targetAges, ...input.compareAges]);
  if (targetAges.length === 0) throw new BadRequestError("targetAges must include at least one value.");

  const courses = resolveSearchCourses(input.course);
  const affiliatedDistrict = getDistrict(input.prefecture);
  const district = sql<string>`coalesce(${publishedMeets.district}, 'kyushu')`;
  // Choose the latest edition before row conditions so removed standards never reappear.
  const latestEdition = sql<number>`(
    select max(editions.season)
    from ${publishedMeets} as editions
    where editions.level = ${publishedMeets.level}
      and editions.name = ${publishedMeets.name}
      and editions.course = ${publishedMeets.course}
      and coalesce(editions.district, 'kyushu') = ${district}
  )`;
  // Some imports have both a migrated catalog identity and a separately verified identity.
  // Resolve the duplicate before looking at a group's available genders, ages or hold state.
  const catalogAliases = db.$with("catalog_aliases", {}).as(sql`
    select legacy.id as catalog_id, verified.id as verified_id, legacy.held, legacy.hold_scopes
    from ${publishedMeets} as legacy
    join ${publishedMeets} as verified on verified.level = legacy.level
      and verified.name = legacy.name and verified.season = legacy.season and verified.course = legacy.course
      and coalesce(verified.district, 'kyushu') = coalesce(legacy.district, 'kyushu')
      and legacy.edition_id <> verified.edition_id
      and (legacy.edition_round is null or verified.edition_round = legacy.edition_round)
      and (legacy.venue is null or verified.venue = legacy.venue)
    join ${standardRevisions} as revision on revision.id = verified.revision_id
    where legacy.level = 'national' and ${inArray(sql`legacy.name`, NATIONAL_LEGACY_SERIES)}
      and exists (
        select 1 from ${standardRevisions} as original
        where original.edition_id = legacy.edition_id and original.origin in ('legacy', 'bootstrap')
      )
      and revision.origin in ('manual', 'monitor')
      and not exists (
        select 1 from ${standardRevisions} as original
        where original.edition_id = verified.edition_id and original.origin in ('legacy', 'bootstrap')
      )
      and exists (
        select 1 from jsonb_array_elements(verified.evidence) as proof(entry)
        where proof.entry->>'verifiedAt' is not null or proof.entry->>'confirmedOn' is not null
      )
  `);

  const found = await db.with(catalogAliases)
    .select({
      meet: {
        id: publishedMeets.id,
        editionId: publishedMeets.editionId,
        name: publishedMeets.name,
        venue: publishedMeets.venue,
        round: publishedMeets.editionRound,
        level: publishedMeets.level,
        district: publishedMeets.district,
        course: publishedMeets.course,
        season: publishedMeets.season,
        held: publishedMeets.held,
        holdScopes: publishedMeets.holdScopes,
        aliasHolds: sql<unknown[]>`coalesce((
          select jsonb_agg(hold_scopes) from catalog_aliases
          where verified_id = ${publishedMeets.id} and held
        ), '[]'::jsonb)`,
        evidence: publishedMeets.evidence,
        editionVersion: publishedMeets.editionVersion,
        metadata: publishedMeets.metadataJson,
      },
      standard: {
        gender: publishedStandards.gender,
        ageMin: publishedStandards.ageMin,
        ageMax: publishedStandards.ageMax,
        region: publishedStandards.region,
        gradeMin: publishedStandards.gradeMin,
        gradeMax: publishedStandards.gradeMax,
        eventCode: publishedStandards.eventCode,
        timeMs: publishedStandards.timeMs,
      },
    })
    .from(publishedMeets)
    .leftJoin(publishedStandards, and(
      eq(publishedStandards.meetId, publishedMeets.id),
      eq(publishedStandards.revisionId, publishedMeets.revisionId),
      eq(publishedStandards.gender, input.gender),
      or(...targetAges.map((age) => {
        const range = targetRange(age);
        return and(lte(publishedStandards.ageMin, range.max), gte(publishedStandards.ageMax, range.min));
      })),
    ))
    .where(and(
      eq(publishedMeets.season, input.season ?? latestEdition),
      sql`not exists (select 1 from catalog_aliases where catalog_id = ${publishedMeets.id})`,
      inArray(publishedMeets.course, courses),
      affiliatedDistrict ? or(sql`${publishedMeets.level} <> 'kyushu'`, eq(district, affiliatedDistrict.code)) : undefined,
      input.prefecture === undefined || input.prefecture === "46" ? undefined : sql`${publishedMeets.level} <> 'kagoshima'`,
    ))
    .orderBy(asc(publishedMeets.name), asc(publishedMeets.course), asc(publishedMeets.id));

  const results: Record<StandardLevel, SearchMeetResult[]> = { national: [], kyushu: [], kagoshima: [] };
  const grouped = new Map<string, {
    editionId: string;
    level: StandardLevel;
    meet: SearchMeetResult;
    matches: MatchedCell[];
    scopes: StandardScope[];
    standards: Array<StandardScope & { timeMs: number | null }>;
    metadata: unknown;
    wholeEditionHeld: boolean;
    districtNeedsReview: boolean;
  }>();

  for (const { meet, standard } of found) {
    // Old API callers can still enumerate the categories. An explicitly
    // unselected prefecture in the current UI always requires district review.
    const districtNeedsReview = meet.level === "kyushu" && !affiliatedDistrict
      && (input.prefecture === null || (meet.district !== null && meet.district !== "kyushu"));
    let group = grouped.get(meet.id);
    if (!group) {
      // Retain a same-season catalog hold on every verified counterpart consistent with its known identity.
      const holdScopes = meet.held ? [meet.holdScopes, ...meet.aliasHolds] : meet.aliasHolds;
      const parsedHolds = holdScopes.map((value) => z.array(scopeSchema).safeParse(value));
      const wholeEditionHeld = parsedHolds.some((hold) => !hold.success || hold.data.length === 0);
      const evidence = toPublicEvidence(meet.evidence);
      const terms = toPublicTerms(meet.metadata);
      group = {
        editionId: meet.editionId,
        level: meet.level,
        meet: {
          meet_id: meet.id, meet_name: meet.name, meet_season: meet.season, meet_course: meet.course,
          edition_id: meet.editionId,
          meet_venue: meet.venue,
          meet_round: meet.round,
          ...(wholeEditionHeld ? { status: "held" as const } : districtNeedsReview ? { status: "review" as const } : {}),
          evidence,
          confirmed_at: latestConfirmation(evidence),
          version: meet.editionVersion,
          terms: wholeEditionHeld ? null : terms,
          items: [],
        },
        matches: [],
        standards: [],
        metadata: meet.metadata,
        wholeEditionHeld,
        districtNeedsReview,
        scopes: parsedHolds.flatMap((hold) => hold.success ? hold.data : [])
          .filter((scope) => appliesToCourse(scope.course, meet.course, input.course)),
      };
      if (meet.level === "kagoshima" && meet.name === "桜島カップ" && meet.season === 2026) {
        group.meet.note = "鹿児島県内の選手には、未公認大会や練習会の記録を使える場合があります。";
      }
      grouped.set(meet.id, group);
    }

    if (!standard) continue;
    const scope = { ...standard, course: meet.course };
    if (meet.level === "national" && /日本選手権.*ジュニア特例枠/.test(meet.name)) {
      scope.gradeMax = Math.min(scope.gradeMax ?? 12, 12);
    }
    group.standards.push(scope);
    for (const age of targetAges) {
      getMatchForCell(
        group.matches, { event_code: scope.eventCode, age }, scope, input, standard.timeMs,
        group.wholeEditionHeld || standard.timeMs === null, districtNeedsReview,
      );
    }
  }

  const resultsByEdition = new Map<string, SearchMeetResult[]>();
  for (const { editionId, level, meet, matches, scopes, standards, metadata, wholeEditionHeld, districtNeedsReview } of grouped.values()) {
    for (const scope of scopes) {
      for (const age of targetAges) {
        getMatchForCell(matches, { event_code: scope.eventCode, age }, scope, input, null, true, false);
      }
    }
    const cells = new Map<string, MatchedCell[]>();
    for (const match of matches) {
      const key = `${match.event_code}|${match.age}`;
      const cell = cells.get(key);
      if (cell) cell.push(match);
      else cells.set(key, [match]);
    }
    meet.items = [...cells.values()].map(resolveCell).sort((a, b) =>
      compareEventCode(a.event_code, b.event_code) || a.age - b.age,
    );
    if (meet.items.length && meet.items.every((item) => item.status === "held")) meet.terms = null;
    meet.official_rows = resolveOfficialRows(standards, scopes, metadata, input, targetAges, wholeEditionHeld, districtNeedsReview);
    if (meet.items.length || meet.official_rows.length || meet.status === "held") {
      results[level].push(meet);
      const editionResults = resultsByEdition.get(editionId);
      if (editionResults) editionResults.push(meet);
      else resultsByEdition.set(editionId, [meet]);
    }
  }
  const [monitoring, monitorHealth] = await Promise.all([
    getEditionMonitorStatus([...resultsByEdition.keys()]).catch(() => new Map<string, NonNullable<SearchMeetResult["monitoring"]>>()),
    getWeeklyMonitorHealth(),
  ]);
  for (const [editionId, status] of monitoring) {
    for (const meet of resultsByEdition.get(editionId) ?? []) meet.monitoring = status;
  }

  return { targetAges, season: input.season, course: input.course, gender: input.gender, monitorHealth, results };
}
