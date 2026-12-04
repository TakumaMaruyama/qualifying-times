import { z } from "zod";

import { PREFECTURES } from "@/lib/affiliation";
import { COMPARE_AGE_MAX_BUCKET, COMPARE_AGE_MIN } from "@/lib/compare-age";
import { courseSchema, EVENT_CODE_REGEX, genderSchema, type Gender } from "@/lib/domain";
import { compareEventCode } from "@/lib/event";
import { officialClassSchema } from "@/lib/official-class-schema.mjs";
import { matchStandardApplicability } from "@/lib/standard-applicability";
import { formatTimeMs } from "@/lib/time";

const LEGACY_OPEN_AGE = 99;
const MAX_STORED_AGE = 120;

const conditionSchema = z.object({
  gender: genderSchema,
  ageMin: z.number().int().min(0).max(MAX_STORED_AGE),
  ageMax: z.number().int().min(0).max(MAX_STORED_AGE),
  gradeMin: z.number().int().min(1).max(13).nullable(),
  gradeMax: z.number().int().min(1).max(13).nullable(),
  region: z.string().min(1).max(100).nullable(),
  eventCode: z.string().regex(EVENT_CODE_REGEX),
});

export const scopeSchema = conditionSchema.extend({ course: courseSchema });

export type StandardScope = z.infer<typeof scopeSchema>;

type Condition = Omit<StandardScope, "course">;
type Standard = Condition & { timeMs: number | null };

type OfficialClass = z.infer<typeof officialClassSchema>;

export type OfficialStandardRow = {
  event_code: string;
  age_min: number;
  age_max: number;
  grade_min: number | null;
  grade_max: number | null;
  region: string | null;
  time: string | null;
  status?: "held" | "review";
  class_label?: string;
  source_note?: string;
  qualification?: "review";
  reference?: "printed" | "scope_unknown";
};

type Selection = { gender: Gender; prefecture?: string | null; grade: number | null };
type Candidate = Standard & {
  held: boolean;
  sourceOnly: boolean;
  label?: string;
  note?: string;
  qualificationReview?: true;
  reference?: OfficialStandardRow["reference"];
};

type Applicable = {
  row: Candidate;
  regionRank: number;
  gradeRank: number;
  review: boolean;
};

export function upperAge(age: number) {
  return age === LEGACY_OPEN_AGE ? MAX_STORED_AGE : age;
}

export function targetRange(age: number) {
  return {
    min: age === COMPARE_AGE_MIN ? 0 : age,
    max: age === COMPARE_AGE_MAX_BUCKET ? MAX_STORED_AGE : age,
  };
}

export function formatAgeRange(min: number, max: number) {
  if (min === max) return `${min}歳`;
  if (min === 0 && upperAge(max) < MAX_STORED_AGE) return `${max}歳以下`;
  if (upperAge(max) >= MAX_STORED_AGE) return min === 0 ? "年齢区分なし" : `${min}歳以上`;
  return `${min}〜${max}歳`;
}

function regionKey(region: string | null) {
  return region?.replace(/^kagoshima(?=-)/, "46").replace(/^([0-9]{2})-in$/, "$1") ?? null;
}

function conditionKey(row: Condition) {
  return JSON.stringify([row.gender, row.eventCode, row.ageMin, upperAge(row.ageMax), row.gradeMin, row.gradeMax, regionKey(row.region)]);
}

function readClasses(metadata: unknown): OfficialClass[] {
  if (!metadata || typeof metadata !== "object" || !("officialClasses" in metadata)) return [];
  if (!Array.isArray(metadata.officialClasses)) return [];
  return metadata.officialClasses.flatMap((entry) => {
    const parsed = officialClassSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

function scopeApplies(row: Condition, input: Selection) {
  return row.gender === input.gender ? matchStandardApplicability(row, input.prefecture, input.grade) : null;
}

function overlapsSelection(row: Condition, ages: number[]) {
  return ages.some((age) => {
    const range = targetRange(age);
    return row.ageMin <= range.max && upperAge(row.ageMax) >= range.min;
  });
}

function scopesOverlap(row: Condition, hold: Condition, input: Selection, ages: number[]) {
  if (row.eventCode !== hold.eventCode || row.gender !== hold.gender) return false;
  const ageMin = Math.max(row.ageMin, hold.ageMin);
  const ageMax = Math.min(upperAge(row.ageMax), upperAge(hold.ageMax));
  if (ageMin > ageMax || !overlapsSelection({ ...row, ageMin, ageMax }, ages)) return false;
  if (Math.max(row.gradeMin ?? 1, hold.gradeMin ?? 1) > Math.min(row.gradeMax ?? 13, hold.gradeMax ?? 13)) return false;
  return Boolean(input.prefecture) || row.region === null || hold.region === null
    || PREFECTURES.some(({ code }) => scopeApplies(row, { ...input, prefecture: code }) && scopeApplies(hold, { ...input, prefecture: code }));
}

function isMoreSpecific(other: Applicable, candidate: Applicable) {
  return other.regionRank >= candidate.regionRank && other.gradeRank >= candidate.gradeRank
    && (other.regionRank > candidate.regionRank || other.gradeRank > candidate.gradeRank);
}

function preferredCandidate(candidate: Applicable, eventCandidates: Applicable[], input: Selection, ages: number[]) {
  const { row } = candidate;
  const selectedRanges = ages.map(targetRange).filter(({ min, max }) => min <= upperAge(row.ageMax) && max >= row.ageMin);
  const preferredRanges = selectedRanges.filter(({ min, max }) => row.held || row.sourceOnly || !eventCandidates.some((other) => {
    if (other.row.sourceOnly || (!input.prefecture && other.regionRank > candidate.regionRank)
      || (input.grade === null && other.gradeRank > candidate.gradeRank)) return false;
    return isMoreSpecific(other, candidate) && other.row.ageMin <= Math.max(min, row.ageMin)
      && upperAge(other.row.ageMax) >= Math.min(max, upperAge(row.ageMax));
  }));
  if (!preferredRanges.length) return null;
  const partial = !preferredRanges.some(({ min, max }) => row.ageMin <= min && upperAge(row.ageMax) >= max);
  return { ...candidate, review: candidate.review || partial };
}

function publicRow(row: Candidate, review: boolean, conflicting: boolean): OfficialStandardRow {
  const scope = {
    event_code: row.eventCode, age_min: row.ageMin, age_max: upperAge(row.ageMax),
    grade_min: row.gradeMin, grade_max: row.gradeMax, region: row.region,
  };
  if (row.held) return { ...scope, time: null, status: "held" };
  if (conflicting || row.timeMs === null) return { ...scope, time: null, status: "review" };
  return {
    ...scope,
    time: formatTimeMs(row.timeMs),
    ...(review ? { status: "review" as const } : {}),
    ...(row.label ? { class_label: row.label } : {}),
    ...(row.note ? { source_note: row.note } : {}),
    ...(row.qualificationReview ? { qualification: "review" as const } : {}),
    ...(row.reference ? { reference: row.reference } : {}),
  };
}

export function resolveOfficialRows(
  standards: Standard[],
  holds: StandardScope[],
  metadata: unknown,
  input: Selection,
  ages: number[],
  wholeEditionHeld: boolean,
  districtNeedsReview: boolean,
): OfficialStandardRow[] {
  const classes = wholeEditionHeld ? [] : readClasses(metadata);
  const annotations = new Map(classes.filter((entry) => entry.timeMs === undefined).map((entry) => [conditionKey(entry), entry]));
  const standardKeys = new Set(standards.map(conditionKey));
  const applicableHolds = holds.filter((hold) => scopeApplies(hold, input) && overlapsSelection(hold, ages));
  const candidates: Candidate[] = [];
  for (const row of standards) {
    const annotation = annotations.get(conditionKey(row));
    candidates.push({
      ...row, label: annotation?.label, note: annotation?.note, reference: annotation?.reference,
      qualificationReview: annotation?.qualificationReview, sourceOnly: false, held: wholeEditionHeld || row.timeMs === null,
    });
  }
  for (const entry of classes) {
    if (entry.timeMs === undefined || (entry.reference === "printed" && standardKeys.has(conditionKey(entry)))) continue;
    candidates.push({ ...entry, timeMs: entry.timeMs, sourceOnly: true, held: false });
  }
  const byEvent = new Map<string, Applicable[]>();
  for (const row of candidates) {
    const match = scopeApplies(row, input);
    if (!match || !overlapsSelection(row, ages)) continue;
    const held = row.held || applicableHolds.some((hold) => scopesOverlap(row, hold, input, ages));
    const eventCandidates = byEvent.get(row.eventCode) ?? [];
    eventCandidates.push({ row: { ...row, held }, ...match, review: districtNeedsReview || match.review });
    byEvent.set(row.eventCode, eventCandidates);
  }

  const exact = new Map<string, { row: Candidate; review: boolean; conflict: boolean }>();
  for (const eventCandidates of byEvent.values()) {
    const preferred = eventCandidates.map((candidate) => preferredCandidate(candidate, eventCandidates, input, ages))
      .filter((candidate) => candidate !== null);
    for (const candidate of preferred) {
      const { row } = candidate;
      const competing = !row.sourceOnly && !row.held && preferred.some((other) =>
        !other.row.sourceOnly && !other.row.held && other.row.timeMs !== row.timeMs && scopesOverlap(other.row, row, input, ages),
      );
      const key = JSON.stringify([conditionKey(row), row.sourceOnly && !row.held ? row.label : null]);
      const previous = exact.get(key);
      exact.set(key, {
        row: previous?.row.held ? previous.row : row,
        review: (previous?.review ?? false) || candidate.review || competing,
        conflict: (previous?.conflict ?? false) || (previous !== undefined && previous.row.timeMs !== row.timeMs),
      });
    }
  }
  for (const hold of applicableHolds) {
    const key = JSON.stringify([conditionKey(hold), null]);
    if (exact.get(key)?.row.held) continue;
    exact.set(key, { row: { ...hold, timeMs: null, held: true, sourceOnly: false }, review: false, conflict: false });
  }
  return [...exact.values()].map(({ row, review, conflict }) => publicRow(row, review, conflict)).sort((a, b) =>
    compareEventCode(a.event_code, b.event_code) || a.age_min - b.age_min || a.age_max - b.age_max
      || (a.grade_min ?? 0) - (b.grade_min ?? 0) || (a.grade_max ?? 0) - (b.grade_max ?? 0)
      || (a.region ?? "").localeCompare(b.region ?? "") || (a.class_label ?? "").localeCompare(b.class_label ?? "", "ja"),
  );
}
