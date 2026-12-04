import { type Course, type StandardLevel } from "@/lib/domain";
import { parseTimeToMs } from "@/lib/time";

export type SearchMeetResult = {
  meet_id: string;
  edition_id?: string;
  meet_name: string;
  meet_season: number;
  meet_course: Course;
  meet_venue?: string | null;
  meet_round?: string | null;
  status?: "held" | "review";
  evidence?: SearchEvidence[];
  confirmed_at?: string | null;
  monitoring?: { last_success_at: string; unavailable: boolean };
  version?: number;
  note?: string;
  terms?: PublicStandardTerms | null;
  items: Array<{ event_code: string; age: number; time: string | null; status?: "held" | "review"; age_range?: string }>;
};

export type SearchEvidence = {
  title: string;
  url: string | null;
  observedAt: string | null;
  recordedAt?: string | null;
  confirmedOn?: string | null;
  verifiedAt?: string | null;
};

export type PublicStandardTerms = {
  kind?: "open" | "selection" | "development";
  requiresEligibilityCheck?: true;
  bothCourses?: true;
  eligibilityPeriod?: { start: string; end: string };
  round?: string;
  tie?: "allowed" | "not_allowed" | "unknown";
  eligibility?: string;
  selection?: string;
  qualificationYear?: number;
  sourceUrl?: string;
};

export function safeSourceUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}

const japanDateTime = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

export function formatConfirmationDate(value: string | null | undefined): string {
  if (!value) return "記録なし";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.replaceAll("-", "/")}（時刻の記録なし）`;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "記録なし" : `${japanDateTime.format(date)}（日本時間）`;
}

export type MeetGroup = {
  key: string;
  name: string;
  courses: SearchMeetResult[];
};

export const NATIONAL_STANDARD_GROUP_LABELS = {
  competition: "全国大会", open: "全国オープン", selection: "派遣標準", development: "強化標準",
} as const;

export function nationalStandardGroupKind(group: MeetGroup): keyof typeof NATIONAL_STANDARD_GROUP_LABELS {
  return group.courses.find((course) => course.terms?.kind)?.terms?.kind ?? "competition";
}

function meetIdentityLabel(meet: SearchMeetResult) {
  const details = [meet.meet_round, meet.meet_venue].filter(Boolean).join("・");
  return details ? `${meet.meet_name}（${details}）` : meet.meet_name;
}

const COURSE_ORDER: Record<Course, number> = {
  LCM: 0,
  SCM: 1,
  ANY: 2,
};

export function standardCourseLabel(meet: SearchMeetResult): string {
  if (meet.meet_course === "SCM") return "短水路";
  if (meet.meet_course === "LCM") return "長水路";
  return meet.terms?.bothCourses ? "短水路・長水路共通" : "水路区分なし";
}

const japanDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" });

export function selectionPeriodStatus(period: PublicStandardTerms["eligibilityPeriod"], date = new Date()): string {
  const today = japanDay.format(date);
  if (!period) return "適用期間を要確認";
  if (today < period.start) return "適用開始前";
  if (today > period.end) return "適用期間終了";
  return "適用期間中";
}

function isNewerMeet(candidate: SearchMeetResult, current: SearchMeetResult): boolean {
  return candidate.meet_season > current.meet_season;
}

export function groupMeets(level: StandardLevel, meets: SearchMeetResult[]): MeetGroup[] {
  const grouped = new Map<string, MeetGroup>();

  for (const meet of meets) {
    const name = meetIdentityLabel(meet);
    const identity = meet.edition_id ?? name;
    const group = grouped.get(identity);

    if (!group) {
      grouped.set(identity, { key: `${level}:${name}`, name, courses: [meet] });
      continue;
    }
    if (meet.meet_round && !group.courses.some((course) => course.meet_round)) {
      group.name = name;
      group.key = `${level}:${name}`;
    }

    const existingIndex = group.courses.findIndex(
      (candidate) => candidate.meet_course === meet.meet_course,
    );
    if (existingIndex === -1) {
      group.courses.push(meet);
      continue;
    }

    if (isNewerMeet(meet, group.courses[existingIndex])) {
      group.courses[existingIndex] = meet;
    }
  }

  const counts = new Map<string, number>();
  for (const group of grouped.values()) counts.set(group.name, (counts.get(group.name) ?? 0) + 1);
  return [...grouped.entries()].map(([identity, group]) => {
    const repeated = (counts.get(group.name) ?? 0) > 1;
    return {
      key: repeated ? `${group.key}:${identity}` : group.key,
      name: repeated && level !== "national" ? `${group.name}（${group.courses[0].meet_season}年度版）` : group.name,
      courses: [...group.courses].sort(
        (left, right) => COURSE_ORDER[left.meet_course] - COURSE_ORDER[right.meet_course],
      ),
    };
  });
}

export function resolveGroupCourse(group: MeetGroup, preferred?: Course): SearchMeetResult {
  if (preferred) {
    const preferredCourse = group.courses.find((course) => course.meet_course === preferred);
    if (preferredCourse) {
      return preferredCourse;
    }
  }

  for (const course of ["LCM", "SCM", "ANY"] as const) {
    const availableCourse = group.courses.find((candidate) => candidate.meet_course === course);
    if (availableCourse) {
      return availableCourse;
    }
  }

  throw new Error("Meet group must contain at least one course.");
}

export function formatStandardTime(value: string): string {
  const timeMs = parseTimeToMs(value);
  if (timeMs === null) {
    return "—";
  }

  const totalHundredths = Math.round(timeMs / 10);
  const minutes = Math.floor(totalHundredths / 6000);
  const seconds = Math.floor((totalHundredths % 6000) / 100);
  const hundredths = totalHundredths % 100;
  const suffix = `${seconds.toString().padStart(2, "0")}.${hundredths
    .toString()
    .padStart(2, "0")}`;

  return minutes === 0
    ? `${seconds}.${hundredths.toString().padStart(2, "0")}`
    : `${minutes}:${suffix}`;
}
