import { normalizeCompareAges } from "@/lib/compare-age";
import { courseSchema, genderSchema } from "@/lib/domain";
import type { ResultConditions } from "@/lib/result-conditions";

export const SEARCH_LAST_INPUT_STORAGE_KEY = "search_last_input_v1";
const RETIRED_HISTORY_STORAGE_KEY = "search_history_v1";

function parseStoredInput(raw: string): ResultConditions | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;

    const gender = genderSchema.safeParse(record.gender);
    const course = courseSchema.safeParse(record.course);
    const ages = Object.prototype.hasOwnProperty.call(record, "targetAges") ? record.targetAges : record.compareAges;
    if (!gender.success || !course.success || !Array.isArray(ages)) return null;

    const targetAges = normalizeCompareAges(ages.map((age: unknown) => Number.parseInt(String(age), 10)));
    return targetAges.length ? { gender: gender.data, course: course.data, targetAges } : null;
  } catch {
    return null;
  }
}

export function readLastSearchInput(): ResultConditions | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY);
    return raw === null ? null : parseStoredInput(raw);
  } catch {
    return null;
  }
}

export function writeLastSearchInput({ gender, course, targetAges }: ResultConditions): void {
  if (typeof window === "undefined" || !targetAges.length) return;
  try {
    window.localStorage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, JSON.stringify({ gender, course, targetAges }));
  } catch {
    // Search still works when this browser disables local storage.
  }
}

export function cleanLegacySearchStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(RETIRED_HISTORY_STORAGE_KEY);
  } catch {
    // A failed history removal should not prevent cleaning the saved search.
  }
  try {
    const storage = window.localStorage;
    const raw = storage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY);
    if (raw === null) return;
    const input = parseStoredInput(raw);
    if (!input) {
      storage.removeItem(SEARCH_LAST_INPUT_STORAGE_KEY);
      return;
    }
    const clean = JSON.stringify(input);
    if (raw !== clean) {
      try {
        storage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, clean);
      } catch {
        storage.removeItem(SEARCH_LAST_INPUT_STORAGE_KEY);
      }
    }
  } catch {
    // A browser may prevent both reading and removing a local storage entry.
  }
}
