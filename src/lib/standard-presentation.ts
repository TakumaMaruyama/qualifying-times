import { type Course, type StandardLevel } from "@/lib/domain";
import { formatGrade, formatRegion } from "@/lib/affiliation";
import type { OfficialStandardRow } from "@/lib/official-standards";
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
  official_rows?: OfficialStandardRow[];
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

export const NATIONAL_STANDARD_GROUP_LABELS = {
  competition: "全国大会", open: "全国オープン", selection: "派遣標準", development: "強化標準",
} as const;

type NationalStandardKind = keyof typeof NATIONAL_STANDARD_GROUP_LABELS;

type SeriesCategory = { label: string; names: string[] };
type SeriesVariant = { key: string; label?: string; categories: SeriesCategory[] };
type NationalSeries = { key: string; name: string; kind: NationalStandardKind; variants: SeriesVariant[] };
type SeriesEntry = { series: NationalSeries; variant: SeriesVariant; category: SeriesCategory };
type SeriesMeet = { entry: SeriesEntry; meet: SearchMeetResult };

type MeetVariant = SeriesVariant & { courses: SearchMeetResult[]; editions: SearchMeetResult[][] };

export type MeetGroup = {
  key: string;
  name: string;
  courses: SearchMeetResult[];
  kind?: NationalStandardKind;
  variants?: MeetVariant[];
};

function joVariant(key: string, label: string): SeriesVariant {
  const fullName = `全国JOCジュニアオリンピックカップ${label}水泳競技大会`;
  return {
    key, label, categories: [
      { label: "年齢別", names: [fullName, `${label}JO`] },
      { label: "CS", names: [`${fullName}（チャンピオンシップ）`, `${fullName}（CS）`] },
    ],
  };
}

function singleSeries(key: string, name: string, kind: NationalStandardKind, categories: SeriesCategory[]): NationalSeries {
  return { key, name, kind, variants: [{ key: "main", categories }] };
}

const nationalSeries: NationalSeries[] = [
  { key: "jo", name: "全国ジュニアオリンピックカップ（JO）", kind: "competition", variants: [
    joVariant("spring", "春季"), joVariant("summer", "夏季"),
  ] },
  singleSeries("japan-championship", "日本選手権", "competition", [
    { label: "一般", names: ["日本選手権"] },
    { label: "ジュニア特例（高校生以下）", names: [
      "日本選手権（ジュニア特例枠）※高校生以下", "日本選手権（ジュニア特例枠）",
    ] },
  ]),
  singleSeries("international-selection", "国際大会派遣標準（個人）", "selection",
    ["派遣S", "派遣Ⅰ", "派遣Ⅱ", "LAスタンダード(A)"].map((label) => ({
      label, names: [`国際大会派遣標準（個人・${label}）`],
    }))),
  singleSeries("development", "強化標準", "development",
    ["インターナショナルS", "インターナショナルA", "インターナショナルB", "インターナショナルC",
      "大学生エリート", "Jr.エリート", "ナショナル"].map((label) => ({
      label, names: [`強化標準（${label}）`],
    }))),
  singleSeries("japan-open", "ジャパンオープン", "open", [
    { label: "", names: ["ジャパンオープン"] },
  ]),
  singleSeries("konami-open", "コナミオープン水泳競技大会", "open", [
    { label: "", names: ["コナミオープン水泳競技大会"] },
  ]),
];

const seriesByName = new Map(nationalSeries.flatMap((series) =>
  series.variants.flatMap((variant) => variant.categories.flatMap((category) =>
    category.names.map((name): [string, SeriesEntry] => [name.normalize("NFKC"), { series, variant, category }]),
  )),
));

function seriesEntry(meet: SearchMeetResult): SeriesEntry | undefined {
  const name = meet.meet_name.normalize("NFKC");
  const known = seriesByName.get(name);
  if (known) return known;
  const kind = meet.terms?.kind;
  const pattern = kind === "selection" ? /^国際大会派遣標準[（(]個人・(.+)[）)]$/
    : kind === "development" ? /^強化標準[（(](.+)[）)]$/ : null;
  const categoryLabel = pattern?.exec(meet.meet_name)?.[1];
  const series = categoryLabel ? nationalSeries.find((item) => item.kind === kind) : undefined;
  if (series && categoryLabel) {
    return { series, variant: series.variants[0], category: { label: categoryLabel, names: [meet.meet_name] } };
  }
}

export function nationalStandardGroupKind(group: MeetGroup): keyof typeof NATIONAL_STANDARD_GROUP_LABELS {
  return group.kind ?? group.courses.find((course) => course.terms?.kind)?.terms?.kind ?? "competition";
}

export function savedSeriesSelection(key: string | undefined): { groupKey: string; variantKey: string } | null {
  if (!key?.startsWith("national:")) return null;
  const name = key.slice("national:".length).normalize("NFKC");
  for (const [alias, { series, variant }] of seriesByName) {
    const suffix = name.startsWith(alias) ? name.slice(alias.length) : null;
    if (suffix !== null && /^(?:\((?:第\d+回(?:・[^)]+)?|東京アクアティクスセンター)\))?(?::[\w-]+)?$/.test(suffix)) {
      return { groupKey: `national:series:${series.key}`, variantKey: variant.key };
    }
  }
  return null;
}

function meetLabel(meet: SearchMeetResult, includeVenue = false) {
  const details = [meet.meet_round, includeVenue ? meet.meet_venue : null].filter(Boolean).join("・");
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

function preferSeriesEdition(candidate: SearchMeetResult, current: SearchMeetResult): boolean {
  // A held result must survive deduplication against a legacy alias for the same edition.
  const held = (meet: SearchMeetResult) => meet.status === "held"
    || (meet.official_rows ?? meet.items).some((row) => row.status === "held");
  if (held(candidate) !== held(current)) return held(candidate);
  const detailRank = (meet: SearchMeetResult) => Number(Boolean(meet.meet_round)) * 2 + Number(Boolean(meet.meet_venue));
  const detailDifference = detailRank(candidate) - detailRank(current);
  if (detailDifference) return detailDifference > 0;
  return (candidate.version ?? 0) > (current.version ?? 0);
}

function buildSeriesGroup(series: NationalSeries, entries: SeriesMeet[], separateEvent?: { key: string; label: string }): MeetGroup {
  const variants = series.variants.flatMap((variant) => {
    const current = entries.filter(({ entry }) => entry.variant === variant);
    if (!current.length) return [];
    const categories = [...new Map([...variant.categories, ...current.map(({ entry }) => entry.category)]
      .map((category) => [category.label, category])).values()];
    const editions = categories.map((category) => {
      const courses = new Map<Course, SearchMeetResult>();
      for (const { entry, meet } of current) {
        if (entry.category.label !== category.label) continue;
        const existing = courses.get(meet.meet_course);
        if (!existing || preferSeriesEdition(meet, existing)) courses.set(meet.meet_course, meet);
      }
      return [...courses.values()];
    });
    const courses = [...new Map(editions.flat().map((meet) => [meet.meet_course, meet])).values()]
      .sort((left, right) => COURSE_ORDER[left.meet_course] - COURSE_ORDER[right.meet_course]);
    return [{ ...variant, categories, editions, courses }];
  });
  return {
    key: `national:series:${series.key}${separateEvent ? `:${separateEvent.key}` : ""}`,
    name: separateEvent?.label ? `${series.name}（${separateEvent.label}）` : series.name,
    kind: series.kind, courses: variants[0].courses, variants,
  };
}

function splitSeriesEvents(entries: SeriesMeet[]): Map<string, SeriesMeet[]> {
  const multiple = (values: Array<string | null | undefined>) => new Set(values.filter(Boolean)).size > 1;
  const roundDiffers = multiple(entries.map(({ meet }) => meet.meet_round));
  const venueDiffers = multiple(entries.map(({ meet }) => meet.meet_venue));
  if (!roundDiffers && !venueDiffers) return new Map([["", entries]]);
  const qualify = ({ meet }: SeriesMeet) => (!roundDiffers || Boolean(meet.meet_round)) && (!venueDiffers || Boolean(meet.meet_venue));
  const identity = ({ meet }: SeriesMeet) => [roundDiffers ? meet.meet_round : null, venueDiffers ? meet.meet_venue : null]
    .filter(Boolean).join("・");
  const explicit = entries.filter(qualify);
  const groups = new Map<string, SeriesMeet[]>();
  for (const member of entries) {
    const { meet } = member;
    const matchingEvents = explicit.filter(({ meet: other }) =>
      (!roundDiffers || !meet.meet_round || meet.meet_round === other.meet_round)
      && (!venueDiffers || !meet.meet_venue || meet.meet_venue === other.meet_venue));
    const matches = [...new Set(matchingEvents.map(identity))];
    // A legacy alias with incomplete details cannot supply times to multiple events.
    if (matches.length > 1 && matchingEvents.some((other) =>
      member.entry.category.label === other.entry.category.label && meet.meet_course === other.meet.meet_course)) continue;
    const key = matches.length === 1 ? matches[0] : identity(member) || "回・会場未登録";
    const group = groups.get(key);
    if (group) group.push(member);
    else groups.set(key, [member]);
  }
  return groups;
}

function buildSeriesGroups(series: NationalSeries, members: SeriesMeet[]): MeetGroup[] {
  const primary: SeriesMeet[] = [];
  const separate: MeetGroup[] = [];
  for (const variant of series.variants) {
    const candidates = members.filter(({ entry }) => entry.variant === variant);
    if (!candidates.length) continue;
    const season = Math.max(...candidates.map(({ meet }) => meet.meet_season));
    const latest = candidates.filter(({ meet }) => meet.meet_season === season);
    const [main, ...others] = splitSeriesEvents(latest).entries();
    if (main) primary.push(...main[1]);
    for (const [identity, entries] of others) {
      const round = entries.find(({ meet }) => meet.meet_round)?.meet.meet_round;
      separate.push(buildSeriesGroup(series, entries, {
        key: [variant.label, identity].filter(Boolean).join("・"),
        label: [variant.label, round].filter(Boolean).join("・"),
      }));
    }
  }
  return [buildSeriesGroup(series, primary), ...separate];
}

export function groupMeets(level: StandardLevel, meets: SearchMeetResult[]): MeetGroup[] {
  const grouped = new Map<string, MeetGroup | NationalSeries>();
  const seriesEntries = new Map<NationalSeries, SeriesMeet[]>();

  for (const meet of meets) {
    const entry = level === "national" ? seriesEntry(meet) : undefined;
    if (entry) {
      const entries = seriesEntries.get(entry.series);
      if (entries) entries.push({ entry, meet });
      else {
        seriesEntries.set(entry.series, [{ entry, meet }]);
        grouped.set(`series:${entry.series.key}`, entry.series);
      }
      continue;
    }
    const identityLabel = meetLabel(meet, true);
    const identity = meet.edition_id ?? identityLabel;
    const key = `${level}:${identityLabel}`;
    const group = grouped.get(identity);

    if (!group || !("courses" in group)) {
      grouped.set(identity, { key, name: meetLabel(meet), courses: [meet] });
      continue;
    }
    if (meet.meet_round && !group.courses.some((course) => course.meet_round)) {
      group.name = meetLabel(meet);
      group.key = key;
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
  for (const group of grouped.values()) {
    if ("courses" in group) counts.set(group.key, (counts.get(group.key) ?? 0) + 1);
  }
  return [...grouped.entries()].flatMap(([identity, group]) => {
    if (!("courses" in group)) return buildSeriesGroups(group, seriesEntries.get(group) ?? []);
    const repeated = (counts.get(group.key) ?? 0) > 1;
    return [{
      key: repeated ? `${group.key}:${identity}` : group.key,
      name: repeated && level !== "national" ? `${group.name}（${group.courses[0].meet_season}年度版）` : group.name,
      courses: [...group.courses].sort(
        (left, right) => COURSE_ORDER[left.meet_course] - COURSE_ORDER[right.meet_course],
      ),
    }];
  });
}

export function resolveGroupCourse(group: { courses: SearchMeetResult[] }, preferred?: Course): SearchMeetResult {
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

export function resolveGroupVariant(group: MeetGroup, preferred?: string) {
  return group.variants?.find((variant) => variant.key === preferred) ?? group.variants?.[0];
}

const IBARAKI_YUME_2026_GRADES: Record<string, string> = {
  "1-3": "小3以下",
  "4-5": "小4・5",
  "6-7": "小6・中1",
  "8-9": "中2・3",
  "10-12": "高校生",
  "13-13": "大学生以上",
};

function sourceGradeLabel(row: OfficialStandardRow, meet: SearchMeetResult | undefined): string | undefined {
  if (meet?.meet_season !== 2026) return undefined;
  const hasSource = (url: string) => meet.terms?.sourceUrl
    ? meet.terms.sourceUrl === url : meet.evidence?.some((source) => source.url === url);
  const { age_min: ageMin, age_max: ageMax, grade_min: gradeMin, grade_max: gradeMax } = row;
  if (meet.meet_name === "いきいき茨城ゆめカップ（関東地域春季）"
    && hasSource("https://b3dd16ff-a684-4c41-bfb8-612ebbde3578.filesusr.com/ugd/176d24_34ea3ef8dc8a4a2784215d2b56b335d6.pdf")) {
    return IBARAKI_YUME_2026_GRADES[`${gradeMin}-${gradeMax}`];
  }
  if (meet.meet_name === "わかやまオープン水泳競技大会" && ageMin === 18 && ageMax === 18
    && hasSource("https://www.wakayama-swim.or.jp/schedule/2026/3026619/3026619.pdf")) {
    if (gradeMin === 10 && gradeMax === 12) return "高校生";
    if (gradeMin === 13 && gradeMax === 13) return "大学生・社会人";
  }
  if (meet.meet_name === "コナミオープン水泳競技大会" && ageMin === 17 && ageMax === 18
    && gradeMin === 10 && gradeMax === 12 && hasSource("https://www.konamiopen.jp/2027/file/information_1st.pdf")) {
    return "高校生";
  }
}

export function standardScopeLabel(row: OfficialStandardRow, meet?: SearchMeetResult): string {
  const { age_min: min, age_max: max, grade_min: gradeMin, grade_max: gradeMax } = row;
  const age = min === 0 && max === 120 ? null : min === max ? `${min}歳`
    : min === 0 ? `${max}歳以下` : max === 120 ? `${min}歳以上` : `${min}〜${max}歳`;
  let grade = null;
  if (gradeMin !== null && gradeMax !== null) {
    const start = formatGrade(gradeMin);
    const end = formatGrade(gradeMax);
    const school = /^(小学|中学|高校)(\d+)年$/.exec(start);
    grade = start === end ? start : school && end.startsWith(school[1])
      ? `${school[1]}${school[2]}〜${end.slice(school[1].length)}` : `${start}〜${end}`;
  } else if (gradeMin !== null) {
    grade = `${formatGrade(gradeMin)}以上`;
  } else if (gradeMax !== null) {
    grade = gradeMax === 12 ? "高校生以下" : `${formatGrade(gradeMax)}以下`;
  }
  return [row.class_label ?? [age, sourceGradeLabel(row, meet) ?? grade].filter(Boolean).join("・"), row.region ? formatRegion(row.region) : null]
    .filter(Boolean).join("・");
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
