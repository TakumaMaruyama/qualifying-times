import { z } from "zod";

const region = /^(?:(?:0[1-9]|[1-3][0-9]|4[0-7])(?:-in|-out)?|kagoshima-in|kagoshima-out|district:(?:hokkaido|tohoku|kanto|hokuriku|shinetsu|tokai|kinki|chugoku|shikoku|kyushu)(?:-out)?)$/;
const age = z.number().int().min(0).max(120);
const grade = z.number().int().min(1).max(13);

export const officialScopeSchema = z.object({
  region: z.string().regex(region).nullish(),
  gender: z.enum(["M", "F"]), ageMin: age, ageMax: age,
  gradeMin: grade.nullish(), gradeMax: grade.nullish(),
  eventCode: z.string().regex(/^((FR|BK|BR|FL|IM)_\d{2,4}|(FRR|MRR)_\dX\d{2,4})$/),
});

export function validScope(row) {
  return row.ageMin <= row.ageMax
    && (row.gradeMin === null) === (row.gradeMax === null)
    && (row.gradeMin === null || row.gradeMin <= row.gradeMax);
}

const text = z.string().trim().min(1).max(1000);
export const officialClassSchema = officialScopeSchema.extend({
  label: text.optional(),
  note: text.optional(),
  qualificationReview: z.literal(true).optional(),
  reference: z.enum(["scope_unknown", "printed"]).optional(),
  timeMs: z.number().int().min(10).max(2147483647).multipleOf(10).optional(),
}).strict().transform((entry) => ({
  ...entry,
  region: entry.region ?? null,
  gradeMin: entry.gradeMin ?? null,
  gradeMax: entry.gradeMax ?? null,
})).refine(validScope).refine((entry) => {
  if (entry.timeMs === undefined) {
    return !entry.reference && Boolean(entry.label || entry.note || entry.qualificationReview);
  }
  if (!entry.label || !entry.note || !entry.qualificationReview || !entry.reference) return false;
  const ageUnknown = entry.ageMin === 0 && entry.ageMax === 120;
  return entry.reference === "scope_unknown"
    ? ageUnknown && entry.gradeMin === null && entry.region === null
    : !ageUnknown;
}, "資料掲載値の区分、範囲、注記を確認してください。");
