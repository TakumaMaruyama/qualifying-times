"use client";

import { Fragment, useId, useState } from "react";
import { getDistrict } from "@/lib/affiliation";
import { STANDARD_LEVELS, type StandardLevel } from "@/lib/domain";
import { formatCompareAgeLabel } from "@/lib/compare-age";
import { formatEventCodeLabel } from "@/lib/event";
import { formatConfirmationDate, groupMeets, resolveGroupCourse, formatStandardTime,
  NATIONAL_STANDARD_GROUP_LABELS, nationalStandardGroupKind, selectionPeriodStatus, standardCourseLabel,
  type SearchMeetResult } from "@/lib/standard-presentation";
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

function weeklyWarning(health: WeeklyMonitorHealth) {
  switch (health.status) {
    case "unconnected": return "週次監視は本番に未接続です。";
    case "unavailable": return "週次監視の状態を取得できません。";
    case "incomplete": return "今週の巡回で一部の公式資料を確認できませんでした。";
    case "missed": return "月曜10時までに今週の巡回が完了しませんでした。";
    default: return null;
  }
}

function SourceDates({ source }: { source: NonNullable<SearchMeetResult["evidence"]>[number] }) {
  const dates = [
    source.observedAt ? `取得 ${formatConfirmationDate(source.observedAt)}` : null,
    source.recordedAt ? `登録 ${formatConfirmationDate(source.recordedAt)}` : null,
  ].filter(Boolean);
  return dates.length ? <span className="block text-xs">{dates.join(" ／ ")}</span> : null;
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
  const group = groups.find((item) => item.key === preferences.meetByLevel[preferences.level]) ?? groups[0];
  if (!group) return preferences;
  const course = resolveGroupCourse(group, preferences.courseByMeet[group.key]);
  if (group.key === preferences.meetByLevel[preferences.level] && course.meet_course === preferences.courseByMeet[group.key]) {
    return preferences;
  }
  return {
    ...preferences,
    meetByLevel: { ...preferences.meetByLevel, [preferences.level]: group.key },
    courseByMeet: { ...preferences.courseByMeet, [group.key]: course.meet_course },
  };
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
      {monitorWarning ? (
        <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {monitorWarning} 最新情報は大会の公式資料をご確認ください。
        </p>
      ) : null}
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
        const selected = resolveGroupCourse(group, preferences.courseByMeet[group.key]);
        const terms = selected.status === "held" || selected.items.every((item) => item.status === "held")
          ? null : selected.terms;
        const kind = nationalStandardGroupKind(group);
        const previousGroup = groups[index - 1];
        const national = preferences.level === "national";
        const showGroupTitle = national && (!previousGroup || nationalStandardGroupKind(previousGroup) !== kind);
        const showPeriodStatus = terms?.kind === "selection" || terms?.kind === "development";
        const period = terms?.eligibilityPeriod;
        const showEligibility = terms?.requiresEligibilityCheck === true || showPeriodStatus;
        const standardLabel = kind === "selection" ? "派遣標準記録" : kind === "development" ? "強化標準記録" : "参加標準記録";
        const courseLabel = standardCourseLabel(selected);
        const heading = national ? `${group.name}（${courseLabel}）` : group.name;
        const titleId = `${id}-${index}-title`;
        const panelId = `${id}-${index}-panel`;
        return <Fragment key={group.key}>
          {showGroupTitle ? <h2 className="px-1 pt-1 text-sm font-semibold text-zinc-700">{NATIONAL_STANDARD_GROUP_LABELS[kind]}</h2> : null}
          <article className="min-w-0 overflow-hidden rounded-lg border border-zinc-200 bg-white">
            <h2>
              <button type="button" id={titleId} aria-expanded={open} aria-controls={panelId}
                onClick={(event) => {
                  const button = event.currentTarget;
                  setClosedKey(open ? group.key : null);
                  onPreferencesChange(resolveAvailablePreferences({ ...preferences, meetByLevel: { ...preferences.meetByLevel, [preferences.level]: group.key } }, data, prefecture));
                  // Collapsing a long preceding table can move the new heading above the viewport.
                  if (!open) requestAnimationFrame(() => {
                    if (button.getBoundingClientRect().top < 0) button.scrollIntoView({ block: "start", behavior: "smooth" });
                  });
                }}
                className={`flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left text-base font-semibold hover:bg-zinc-50 ${FOCUS}`}>
                <span>{heading}{showPeriodStatus ? <span className="mt-0.5 block text-xs font-normal text-zinc-600">{selectionPeriodStatus(period)}</span> : null}</span>
                <span aria-hidden="true" className="shrink-0 text-xl font-normal text-zinc-500">{open ? "−" : "+"}</span>
              </button>
            </h2>
            <div id={panelId} role="region" aria-labelledby={titleId} hidden={!open} className="border-t border-zinc-200">
              {group.courses.length > 1 ? (
                <div role="group" aria-label={`${group.name}の水路`} className="flex gap-2 p-3">
                  {group.courses.map((course) => (
                    <button key={course.meet_course} type="button" aria-pressed={selected.meet_course === course.meet_course}
                      onClick={() => onPreferencesChange({ ...preferences, courseByMeet: { ...preferences.courseByMeet, [group.key]: course.meet_course } })}
                      className={`min-h-11 rounded-md border px-4 py-2 text-sm font-medium ${FOCUS} ${selected.meet_course === course.meet_course ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 text-zinc-700 hover:bg-zinc-50"}`}>
                      {standardCourseLabel(course)}
                    </button>
                  ))}
                </div>
              ) : <p className="px-4 py-3 text-sm text-zinc-600">{courseLabel}の{standardLabel}</p>}
              {showEligibility ? <div className="space-y-1 border-y border-amber-100 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                <p className="font-semibold">{showPeriodStatus ? "標準記録に到達しても、選考・指定は確定しません。" : "出場資格は公式要項で別途ご確認ください。"}</p>
                {terms?.eligibility ? <p>{terms.eligibility}</p> : null}
              </div> : null}
              <div className="space-y-1 border-y border-zinc-100 px-4 py-3 text-sm text-zinc-600">
                <p>{selected.meet_season}年度・原本の照合 {formatConfirmationDate(selected.confirmed_at)}</p>
                {selected.monitoring ? <p>監視の最終取得成功 {formatConfirmationDate(selected.monitoring.last_success_at)}</p> : null}
                {selected.monitoring?.unavailable ? <p className="font-medium text-amber-900">公式サイトを監視できていません。公開済みの確認日時と公式資料をご確認ください。</p> : null}
                {selected.evidence?.length ? <ul className="space-y-1">
                  {selected.evidence.map((source, index) => <li key={`${source.title}-${index}`}>
                    {source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{source.title}</a> : source.title}
                    <SourceDates source={source} />
                  </li>)}
                </ul> : <p>出典の記録なし</p>}
                {terms?.round ? <p>区分 {terms.round}</p> : null}
                <p>標準記録と同タイム {terms?.tie === "allowed" ? "可" : terms?.tie === "not_allowed" ? "不可" : "要確認"}</p>
                {terms?.qualificationYear ? <p>指定資格級 {terms.qualificationYear}年度</p> : null}
                {!showEligibility && terms?.eligibility ? <p>{terms.eligibility}</p> : null}
                {period ? <p>適用期間 {period.start.replaceAll("-", "/")}〜{period.end.replaceAll("-", "/")}（{selectionPeriodStatus(period)}）</p> : null}
                {terms?.selection ? <p>{terms.selection}</p> : null}
                {terms?.sourceUrl ? <a href={terms.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-block underline">適用条件の公式資料</a> : null}
                {selected.note ? <p>{selected.note}</p> : null}
                {selected.status === "held" || selected.items.some((item) => item.status === "held") ? (
                  <p role="status" className="font-medium text-amber-900">要確認。訂正の確認中です。</p>
                ) : null}
                {selected.status === "review" || selected.items.some((item) => item.status === "review") ? (
                  <p className="font-medium text-amber-900">「要確認」の項目は、所属や学年などの条件を選び、公式資料でご確認ください。複数年齢にまたがる学年条件は、年齢を1つに絞ると確認できます。</p>
                ) : null}
                <p>参加・派遣には、大会要項の資格や選考条件も適用されます。</p>
              </div>
              {selected.items.length ? <div role="region" aria-label={`${group.name}の記録表（横にスクロールできます）`} tabIndex={0} className={`max-w-full overflow-x-auto overscroll-x-contain ${FOCUS}`}>
                <table className="w-full border-collapse text-base tabular-nums">
                  <caption className="sr-only">
                    {group.name}・{courseLabel}・{data.gender === "M" ? "男子" : "女子"}の{standardLabel}
                  </caption>
                  <thead>
                    <tr className="border-b border-zinc-200 bg-zinc-50 text-sm">
                      <th scope="col" className="sticky left-0 z-10 min-w-32 bg-zinc-50 px-4 py-3 text-left">種目</th>
                      {data.targetAges.map((age) => <th scope="col" key={age} className="min-w-24 whitespace-nowrap px-4 py-3 text-right">{formatCompareAgeLabel(age)}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from(new Set(selected.items.map((item) => item.event_code))).map((eventCode) => {
                      const times = new Map(selected.items.filter((item) => item.event_code === eventCode).map((item) => [item.age, item]));
                      return (
                        <tr key={eventCode} className="border-b border-zinc-100 last:border-b-0">
                          <th scope="row" className="sticky left-0 z-10 bg-white px-4 py-3 text-left text-sm font-normal">{formatEventCodeLabel(eventCode)}</th>
                          {data.targetAges.map((age) => {
                            const item = times.get(age);
                            return <td key={age} className="whitespace-nowrap px-4 py-3 text-right font-medium">
                              {item?.status ? <span className="text-sm text-amber-900">要確認
                                {item.age_range ? <span className="block text-xs">対象 {item.age_range}</span> : null}
                              </span>
                                : item?.time ? formatStandardTime(item.time) : <span aria-label="標準記録なし">—</span>}
                            </td>;
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div> : null}
            </div>
          </article>
        </Fragment>;
      })}
    </section>
  );
}
