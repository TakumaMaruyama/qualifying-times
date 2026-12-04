import type { z } from "zod";
import type { Gender } from "./domain";

export type OfficialClass = {
  region: string | null;
  gender: Gender;
  ageMin: number;
  ageMax: number;
  gradeMin: number | null;
  gradeMax: number | null;
  eventCode: string;
  label?: string;
  note?: string;
  qualificationReview?: true;
  reference?: "scope_unknown" | "printed";
  timeMs?: number;
};

export const officialClassSchema: z.ZodType<OfficialClass>;
