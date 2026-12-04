import { z } from "zod";

import { courseSchema, EVENT_CODE_REGEX, genderSchema, standardLevelSchema, type Gender } from "@/lib/domain";
import { BadRequestError } from "@/lib/errors";
import {
  findStandardEdition,
  getStandardRevision,
  type CandidateRow,
} from "@/lib/standard-revisions";
import { formatTimeMs, parseTimeToMs } from "@/lib/time";

const districtSchema = z.enum(["hokkaido", "tohoku", "kanto", "hokuriku", "shinetsu", "tokai", "kinki",
  "chugoku", "shikoku", "kyushu"]);
const regionPattern = /^(?:(?:0[1-9]|[1-3][0-9]|4[0-7])(?:-in|-out)?|kagoshima-in|kagoshima-out|district:(?:hokkaido|tohoku|kanto|hokuriku|shinetsu|tokai|kinki|chugoku|shikoku|kyushu)(?:-out)?)$/;
const metadataSchema = z.record(z.string(), z.unknown());

export const adminImportRequestSchema = z.object({
  level: standardLevelSchema,
  season: z.coerce.number().int().min(1900).max(3000),
  course: courseSchema,
  meetName: z.string().trim().min(1, "meetName is required."),
  meetDate: z.iso.date().nullish(),
  meetDateEnd: z.iso.date().nullish(),
  meetMetadata: metadataSchema.nullish(),
  venue: z.string().trim().min(1).max(1000).nullish(),
  district: districtSchema.nullish(),
  effectiveOn: z.iso.date().nullish(),
  original: z.object({
    title: z.string().trim().min(1).max(1000),
    bodyBase64: z.string().min(1).max(12_000_000),
    mediaType: z.enum(["application/pdf", "text/html", "text/plain", "text/csv", "application/json"]),
  }).optional(),
  jsonText: z.string().min(1).max(4_000_000),
}).superRefine((value, ctx) => {
  if (value.meetDateEnd && (!value.meetDate || value.meetDateEnd < value.meetDate)) {
    ctx.addIssue({ code: "custom", message: "終了日には開催開始日以降の日付を指定してください。" });
  }
  if (value.district && value.level !== "kyushu") {
    ctx.addIssue({ code: "custom", message: "地区を指定するには地区大会を選んでください。" });
  }
});

const sourceSchema = z.object({
  title: z.string().trim().min(1),
  url: z.url({ protocol: /^https?$/ }).nullable(),
  pages: z.array(z.number().int().nonnegative()).nullable(),
});

const importPayloadSchema = z.object({
  source: sourceSchema,
  rows: z.array(z.unknown()).min(1).max(10000),
});

const importRowSchema = z.object({
  gender: genderSchema,
  age_min: z.number().int().min(0).max(120),
  age_max: z.number().int().min(0).max(120),
  grade_min: z.number().int().min(1).max(13).nullish(),
  grade_max: z.number().int().min(1).max(13).nullish(),
  region: z.string().regex(regionPattern).nullish(),
  event_code: z.string().trim().regex(EVENT_CODE_REGEX),
  time: z.string().trim().min(1),
}).superRefine((row, ctx) => {
  if (row.age_min > row.age_max || (row.grade_min == null) !== (row.grade_max == null)
    || (row.grade_min != null && row.grade_max != null && row.grade_min > row.grade_max)) {
    ctx.addIssue({ code: "custom", message: "年齢または学年の範囲を確認してください。" });
  }
});

export type AdminImportRequest = z.infer<typeof adminImportRequestSchema>;

export type ImportError = { rowIndex: number | null; message: string };

export type NormalizedImportRow = {
  rowIndex: number;
  gender: Gender;
  age_min: number;
  age_max: number;
  grade_min: number | null;
  grade_max: number | null;
  region: string | null;
  event_code: string;
  time: string;
  time_ms: number;
  status: "add" | "update" | "skip";
};

function messages(issues: z.ZodIssue[]) {
  return issues.map((issue) =>
    `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`).join(", ");
}

export function validateAdminImportRequest(input: unknown): AdminImportRequest {
  const parsed = adminImportRequestSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestError(messages(parsed.error.issues));
  return parsed.data;
}

function key(row: Pick<CandidateRow, "gender" | "ageMin" | "ageMax" | "gradeMin" | "gradeMax" | "region" | "eventCode">) {
  return JSON.stringify([row.gender, row.ageMin, row.ageMax, row.gradeMin ?? null, row.gradeMax ?? null,
    row.region ?? null, row.eventCode]);
}

export async function prepareImport(input: AdminImportRequest) {
  let json: unknown;
  try {
    json = JSON.parse(input.jsonText);
  } catch {
    throw new BadRequestError("JSONの記述形式を確認してください。");
  }

  const parsed = importPayloadSchema.safeParse(json);
  if (!parsed.success) throw new BadRequestError(messages(parsed.error.issues));

  const terms = input.meetMetadata?.standardTerms;
  const round = terms && typeof terms === "object" && "round" in terms && typeof terms.round === "string"
    ? terms.round : undefined;
  const identity = { level: input.level, season: input.season, name: input.meetName,
    district: input.district, venue: input.venue, round };
  let edition = await findStandardEdition({ ...identity, course: input.course });
  if (!edition && input.venue) {
    edition = await findStandardEdition(identity);
  }
  if (!edition && input.level === "kyushu" && !input.district) {
    throw new BadRequestError("地区大会を新規登録する場合は開催地区を選択してください。");
  }
  const active = edition?.activeRevisionId ? await getStandardRevision(edition.id, edition.activeRevisionId) : null;
  const member = active?.members.find((item) => item.course === input.course);
  const oldRows = new Map((active?.rows ?? []).filter((row) => row.course === input.course).map((row) => [key(row), row]));
  const rows: CandidateRow[] = [];
  const normalizedRows: NormalizedImportRow[] = [];
  const errors: ImportError[] = [];
  const counts = { total: parsed.data.rows.length, add: 0, update: 0, skip: 0, remove: 0, error: 0 };
  const seen = new Set<string>();

  for (const [rowIndex, value] of parsed.data.rows.entries()) {
    const parsedRow = importRowSchema.safeParse(value);
    if (!parsedRow.success) {
      errors.push({ rowIndex, message: messages(parsedRow.error.issues) });
      continue;
    }
    const row = parsedRow.data;
    const timeMs = parseTimeToMs(row.time);
    if (timeMs === null || timeMs <= 0) {
      errors.push({ rowIndex, message: "正のタイムを100分の1秒単位で指定してください。" });
      continue;
    }
    const candidate = {
      course: input.course, gender: row.gender, ageMin: row.age_min, ageMax: row.age_max,
      gradeMin: row.grade_min ?? null, gradeMax: row.grade_max ?? null,
      region: row.region ?? null, eventCode: row.event_code, timeMs,
    };
    const rowKey = key(candidate);
    if (seen.has(rowKey)) {
      errors.push({ rowIndex, message: "同じ適用条件の行が複数あります。" });
      continue;
    }
    seen.add(rowKey);
    rows.push(candidate);
    const old = oldRows.get(rowKey);
    const status = old ? old.timeMs === timeMs ? "skip" : "update" : "add";
    counts[status]++;
    normalizedRows.push({
      rowIndex, gender: row.gender, age_min: row.age_min, age_max: row.age_max,
      grade_min: candidate.gradeMin, grade_max: candidate.gradeMax, region: candidate.region,
      event_code: row.event_code, time: formatTimeMs(timeMs), time_ms: timeMs, status,
    });
  }
  counts.remove = [...oldRows.keys()].filter((rowKey) => !seen.has(rowKey)).length;
  counts.error = errors.length;
  const meetDate = input.meetDate ?? member?.meetDate ?? null;
  const meetEndDate = input.meetDateEnd ?? member?.meetEndDate ?? null;
  const metadata = input.meetMetadata ?? member?.metadata ?? null;
  if (meetEndDate && (!meetDate || meetEndDate < meetDate)) {
    throw new BadRequestError("終了日には開催開始日以降の日付を指定してください。");
  }

  return {
    identity,
    edition,
    member: { course: input.course, meetDate, meetEndDate, metadata },
    rows: [...(active?.rows ?? []).filter((row) => row.course !== input.course), ...rows],
    preview: {
      meet: {
        id: member?.id ?? null, level: input.level, season: input.season, course: input.course,
        name: input.meetName, meet_date: meetDate, meet_date_end: meetEndDate, metadata,
        district: edition?.district ?? input.district ?? null, venue: edition?.venue ?? input.venue ?? null,
        exists: Boolean(edition), editionId: edition?.id ?? null, editionVersion: edition?.version ?? 0,
      },
      source: parsed.data.source,
      normalizedRows, errors, counts,
    },
  };
}

export async function buildImportPreview(input: AdminImportRequest) {
  return (await prepareImport(input)).preview;
}
