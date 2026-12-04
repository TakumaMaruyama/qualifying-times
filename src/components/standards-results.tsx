"use client";

import { Fragment, useId, useState } from "react";
import { StandardsTable, type TablePart } from "@/components/standards-table";
import { getDistrict } from "@/lib/affiliation";
import { STANDARD_LEVELS, type StandardLevel } from "@/lib/domain";
import {
  formatConfirmationDate, groupMeets, resolveGroupCourse, resolveGroupVariant, savedSeriesSelection,
  NATIONAL_STANDARD_GROUP_LABELS, nationalStandardGroupKind, safeSourceUrl, selectionPeriodStatus,
  standardCourseLabel, type SearchMeetResult,
} from "@/lib/standard-presentation";
import type { StandardViewPreferences } from "@/lib/standard-view-preferences";
import type { WeeklyMonitorHealth } from "@/lib/weekly-schedule";

export type StandardsSearchResponse = {
  targetAges: number[];
  gender: "M" | "F";
  course: SearchMeetResult["meet_course"];
  season: number | null;
  monitorHealth?: WeeklyMonitorHealth;
  results: Record<StandardLevel, SearchMeetResult[]>;
};

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const SOCIAL_CHAMPIONSHIP_2026_ELIGIBILITY = "日本水泳連盟の競技者登録区分「5：一般」が対象です。";

function weeklyWarning(health: WeeklyMonitorHealth) {
  switch (health.status) {
    case "unavailable": return "週次監視の状態を取得できません。最新情報は公式資料をご確認ください。";
    case "incomplete": return "今週の巡回で一部の公式資料を確認できませんでした。";
    case "missed": return "月曜10時までに今週の巡回が完了しませんでした。";
    default: return null;
  }
}

function canShowKagoshima(prefecture: string | null | undefined) {
  return prefecture === undefined || prefecture === "46";
}

function displayGroups(level: StandardLevel, meets: SearchMeetResult[]) {
  const groups = groupMeets(level, meets);
  if (level !== "national") return groups;
  return Object.keys(NATIONAL_STANDARD_GROUP_LABELS)
    .flatMap((kind) => groups.filter((group) => nationalStandardGroupKind(group) === kind));
}

export function resolveAvailablePreferences(preferences: StandardViewPreferences, data: StandardsSearchResponse, prefecture?: string | null): StandardViewPreferences {
  if (preferences.level === "kagoshima" && !canShowKagoshima(prefecture)) {
    preferences = { ...preferences, level: "national" };
  }
  const groups = displayGroups(preferences.level, data.results[preferences.level]);
  const storedKey = preferences.meetByLevel[preferences.level];
  const legacy = savedSeriesSelection(storedKey);
  const group = groups.find((item) => item.key === storedKey || item.key === legacy?.groupKey) ?? groups[0];
  if (!group) return preferences;
  const storedVariant = preferences.variantByMeet?.[group.key];
  const variant = resolveGroupVariant(group, storedVariant ?? (group.key === legacy?.groupKey ? legacy.variantKey : undefined));
  const storedCourse = preferences.courseByMeet[group.key]
    ?? (storedKey && group.key === legacy?.groupKey ? preferences.courseByMeet[storedKey] : undefined);
  const course = resolveGroupCourse(variant ?? group, storedCourse);
  const coursePreference = variant?.label ? storedCourse ?? course.meet_course : course.meet_course;
  const variantKey = variant?.label ? storedVariant ?? variant.key : undefined;
  if (group.key === storedKey && coursePreference === preferences.courseByMeet[group.key] && variantKey === storedVariant) {
    return preferences;
  }
  return {
    ...preferences,
    meetByLevel: { ...preferences.meetByLevel, [preferences.level]: group.key },
    courseByMeet: {
      ...preferences.courseByMeet,
      [group.key]: coursePreference,
    },
    ...(variantKey ? { variantByMeet: { ...preferences.variantByMeet, [group.key]: variantKey } } : {}),
  };
}

function ChoiceButton({ active, children, onClick }: {
  active: boolean;
  children: string;
  onClick: () => void;
}) {
  return <button type="button" aria-pressed={active} onClick={onClick}
    className={`min-h-11 min-w-20 rounded-md border px-2.5 text-sm font-medium ${FOCUS} ${active ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50"}`}>
    {children}
  </button>;
}

function ConditionsAndSources({ parts, monitoringUnconnected }: { parts: TablePart[]; monitoringUnconnected: boolean }) {
  const meets = parts.flatMap(({ meet }) => meet ? [meet] : []);
  const sources = new Map<string, { title: string; url?: string }>();
  const conditions = new Set<string>();
  for (const { label, meet } of parts) {
    if (!meet) continue;
    for (const source of meet.evidence ?? []) {
      const url = safeSourceUrl(source.url);
      sources.set(url ?? source.title, { title: source.title, url });
    }
    if (meet.status === "held") continue;
    const terms = meet.terms;
    if (terms?.eligibility) conditions.add(terms.eligibility);
    if (terms?.selection) conditions.add(terms.selection);
    if (terms?.tie && terms.tie !== "unknown") conditions.add(`標準と同タイムは${terms.tie === "allowed" ? "可" : "不可"}。`);
    if (terms?.qualificationYear && terms.qualificationYear !== meet.meet_season) {
      conditions.add(`指定資格級は${terms.qualificationYear}年度。`);
    }
    const period = terms?.eligibilityPeriod;
    if (period) conditions.add(`適用期間 ${period.start.replaceAll("-", "/")}〜${period.end.replaceAll("-", "/")}（${selectionPeriodStatus(period)}）`);
    if (meet.note) conditions.add(meet.note);
    if (label === "CS" && !terms?.eligibility && meet.official_rows?.some((row) => row.reference !== "scope_unknown")) {
      conditions.add("CSの出場資格は大会要項をご確認ください。");
    }
    for (const row of meet.official_rows ?? []) {
      if (row.source_note && row.status !== "held") conditions.add(row.source_note);
    }
    const termsUrl = safeSourceUrl(terms?.sourceUrl);
    if (termsUrl && !sources.has(termsUrl)) sources.set(termsUrl, { title: "適用条件の公式資料", url: termsUrl });
  }
  const confirmedAt = meets.flatMap((meet) => meet.confirmed_at ? [meet.confirmed_at] : []).sort().at(-1);
  return <details className="border-t border-zinc-100 text-sm text-zinc-700">
    <summary className={`min-h-11 cursor-pointer rounded-md px-4 py-3 font-medium ${FOCUS}`}>条件・公式資料</summary>
    <div className="space-y-2 px-4 pb-4 text-xs leading-relaxed">
      {conditions.size ? <ul className="space-y-1">{[...conditions].map((condition) => <li key={condition}>{condition}</li>)}</ul> : null}
      {sources.size ? <ul className="space-y-1">
        {[...sources].map(([key, { title, url }]) => <li key={key}>
          {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{title}</a> : title}
        </li>)}
      </ul> : null}
      {confirmedAt ? <p>原本の照合 {formatConfirmationDate(confirmedAt)}</p> : null}
      {monitoringUnconnected ? <p>週次監視は本番に未接続です。</p> : null}
      {!conditions.size && !sources.size && !confirmedAt && !monitoringUnconnected ? <p>条件・出典の記録はありません。</p> : null}
    </div>
  </details>;
}

export function StandardsResults({ data, prefecture, preferences, onPreferencesChange }: {
  data: StandardsSearchResponse;
  prefecture?: string | null;
  preferences: StandardViewPreferences;
  onPreferencesChange: (preferences: StandardViewPreferences) => void;
}) {
  const id = useId();
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const district = getDistrict(prefecture);
  const levelLabels = { national: "全国", kyushu: district?.name ?? "地区大会", kagoshima: "鹿児島" };
  const visibleLevels = STANDARD_LEVELS.filter((level) => level !== "kagoshima" || canShowKagoshima(prefecture));
  const groupsByLevel = Object.fromEntries(STANDARD_LEVELS.map((level) => [level, displayGroups(level, data.results[level])])) as Record<StandardLevel, ReturnType<typeof groupMeets>>;
  const groups = groupsByLevel[preferences.level];
  const activeKey = groups.find((group) => group.key === preferences.meetByLevel[preferences.level])?.key ?? groups[0]?.key;
  const monitorWarning = data.monitorHealth ? weeklyWarning(data.monitorHealth) : null;

  return (
    <section aria-label="大会の標準記録" className="min-w-0 space-y-3">
      {monitorWarning ? <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{monitorWarning}</p> : null}
      <div role="group" aria-label="地域" className={`grid gap-2 ${visibleLevels.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
        {visibleLevels.map((level) => (
          <button key={level} type="button" aria-pressed={preferences.level === level}
            onClick={() => { setClosedKey(null); onPreferencesChange(resolveAvailablePreferences({ ...preferences, level }, data, prefecture)); }}
            className={`min-h-11 rounded-lg border px-2 py-2 text-sm font-semibold ${FOCUS} ${preferences.level === level ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100"}`}>
            {levelLabels[level]}<span className="ml-1 text-xs font-normal">{groupsByLevel[level].length}大会</span>
          </button>
        ))}
      </div>
      {preferences.level === "kyushu" && !district ? (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">所属都道府県を選ぶと、所属地区の大会を確認できます。</p>
      ) : null}
      {groups.length === 0 ? <p role="status" className="rounded-lg border border-zinc-200 bg-white p-5 text-sm text-zinc-600">
        {levelLabels[preferences.level]}には、選択した条件に該当する標準記録が収録されていません。
      </p> : null}
      {groups.map((group, index) => {
        const open = activeKey === group.key && closedKey !== group.key;
        const variant = resolveGroupVariant(group, preferences.variantByMeet?.[group.key]);
        const courses = (variant ?? group).courses;
        const selected = resolveGroupCourse({ courses }, preferences.courseByMeet[group.key]);
        const parts = variant ? variant.categories.map(({ label }, categoryIndex): TablePart => ({
          label,
          meet: variant.editions[categoryIndex].find((meet) => meet.meet_course === selected.meet_course),
        })) : [{ label: "", meet: selected }];
        const activeMeets = parts.flatMap(({ meet }) => meet ? [meet] : []);
        const kind = nationalStandardGroupKind(group);
        const previousGroup = groups[index - 1];
        const national = preferences.level === "national";
        const showGroupTitle = national && (!previousGroup || nationalStandardGroupKind(previousGroup) !== kind);
        const courseLabel = standardCourseLabel(selected);
        const heading = national ? `${group.name}（${courseLabel}）` : group.name;
        const standardLabel = kind === "selection" ? "派遣標準記録" : kind === "development" ? "強化標準記録" : "参加標準記録";
        const period = activeMeets.find((meet) => meet.terms?.eligibilityPeriod)?.terms?.eligibilityPeriod;
        const showSocialEligibility = national && selected.meet_name === "日本社会人選手権水泳競技大会"
          && selected.meet_season === 2026 && selected.status !== "held" && selected.terms?.requiresEligibilityCheck
          && selected.terms.eligibility?.startsWith(SOCIAL_CHAMPIONSHIP_2026_ELIGIBILITY);
        const partialOrFullHold = activeMeets.some((meet) => meet.status === "held" || (meet.official_rows ?? meet.items).some((row) => row.status === "held"));
        const hasTimes = activeMeets.some((meet) => (meet.official_rows ?? meet.items).length);
        const round = activeMeets.find((meet) => meet.meet_round)?.meet_round;
        const titleId = `${id}-${index}-title`;
        const panelId = `${id}-${index}-panel`;
        return <Fragment key={group.key}>
          {showGroupTitle ? <h2 className="px-1 pt-1 text-sm font-semibold text-zinc-700">{NATIONAL_STANDARD_GROUP_LABELS[kind]}</h2> : null}
          <article className="min-w-0 rounded-lg border border-zinc-200 bg-white">
            <h3>
              <button id={titleId} type="button" aria-expanded={open} aria-controls={panelId}
                onClick={(event) => {
                  const button = event.currentTarget;
                  setClosedKey(open ? group.key : null);
                  onPreferencesChange(resolveAvailablePreferences({
                    ...preferences, meetByLevel: { ...preferences.meetByLevel, [preferences.level]: group.key },
                  }, data, prefecture));
                  if (!open) requestAnimationFrame(() => button.scrollIntoView?.({ block: "nearest" }));
                }}
                className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-lg px-3 py-3 text-left text-base font-semibold hover:bg-zinc-50 sm:px-4 ${FOCUS}`}>
                <span>{heading}{period ? <span className="mt-0.5 block text-xs font-normal text-zinc-600">{selectionPeriodStatus(period)}</span> : null}</span>
                <span aria-hidden="true" className="shrink-0 text-xl font-normal text-zinc-500">{open ? "−" : "+"}</span>
              </button>
            </h3>
            <div id={panelId} role="region" aria-labelledby={titleId} hidden={!open} className="border-t border-zinc-200">
              {open ? <>
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
                  <p className="text-sm font-medium text-zinc-700">
                    {selected.meet_season}年度{round ? `・${round}` : ""}{!national ? `・${courseLabel}` : ""}
                  </p>
                  {group.variants && group.variants.length > 1 ? <div role="group" aria-label="開催時期" className="flex flex-wrap gap-1.5">
                    {group.variants.map(({ key, label }) => <ChoiceButton key={key} active={variant?.key === key}
                      onClick={() => onPreferencesChange({
                        ...preferences, variantByMeet: { ...preferences.variantByMeet, [group.key]: key },
                      })}>{label ?? ""}</ChoiceButton>)}
                  </div> : variant?.label ? <span className="text-sm text-zinc-700">{variant.label}</span> : null}
                  {courses.length > 1 ? <div role="group" aria-label={`${group.name}の水路`} className="flex flex-wrap gap-1.5">
                    {courses.map((course) => <ChoiceButton key={course.meet_course} active={selected.meet_course === course.meet_course}
                      onClick={() => onPreferencesChange({
                        ...preferences, courseByMeet: { ...preferences.courseByMeet, [group.key]: course.meet_course },
                      })}>{standardCourseLabel(course)}</ChoiceButton>)}
                  </div> : null}
                </div>
                {showSocialEligibility ? <p className="px-3 pb-2.5 text-xs text-zinc-700 sm:px-4">{SOCIAL_CHAMPIONSHIP_2026_ELIGIBILITY}</p> : null}
                <StandardsTable name={group.name} caption={`${group.name}・${variant?.label ? `${variant.label}・` : ""}${courseLabel}・${data.gender === "M" ? "男子" : "女子"}の${standardLabel}`}
                  parts={parts} compareCategories={Boolean(variant && !variant.label && parts.length > 1)} splitJoEvents={Boolean(variant?.label)} />
                {!hasTimes && !partialOrFullHold ? <p className="px-4 py-2 text-sm text-zinc-600">該当する標準記録はありません。</p> : null}
                {partialOrFullHold || activeMeets.some((meet) => meet.monitoring?.unavailable) ? <div className="space-y-1 px-4 py-2 text-xs font-medium text-amber-900">
                  {partialOrFullHold ? <p role="status">訂正確認中の標準記録があります。</p> : null}
                  {activeMeets.some((meet) => meet.monitoring?.unavailable) ? <p>公式サイトの更新を確認できていません。</p> : null}
                </div> : null}
                <ConditionsAndSources key={`${variant?.key ?? ""}:${selected.meet_course}`} parts={parts} monitoringUnconnected={data.monitorHealth?.status === "unconnected"} />
              </> : null}
            </div>
          </article>
        </Fragment>;
      })}
    </section>
  );
}
