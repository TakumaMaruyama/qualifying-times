import { formatGrade, formatRegion } from "@/lib/affiliation";
import { COURSE_LABELS } from "@/lib/course-label";
import { formatEventCodeLabel } from "@/lib/event";
import type { OfficialClass } from "@/lib/official-class-schema.mjs";
import type { RevisionDiff, RevisionScope, StandardEditionTerms } from "@/lib/standard-revisions";
import { formatStandardTime, safeSourceUrl } from "@/lib/standard-presentation";
import { formatTimeMs } from "@/lib/time";

function formatRange(min: number, max: number, label: (value: number) => string) {
  return min === max ? label(min) : `${label(min)}〜${label(max)}`;
}

export function formatScope(scope: RevisionScope) {
  const age = scope.ageMin === 0 && scope.ageMax >= 99 ? "全年齢"
    : scope.ageMin === 0 ? `${scope.ageMax}歳以下`
    : scope.ageMax >= 99 ? `${scope.ageMin}歳以上`
    : formatRange(scope.ageMin, scope.ageMax, (value) => `${value}歳`);
  const grade = scope.gradeMin !== null || scope.gradeMax !== null
    ? formatRange(scope.gradeMin ?? 1, scope.gradeMax ?? 13, formatGrade)
    : null;
  return [COURSE_LABELS[scope.course], formatRegion(scope.region), scope.gender === "M" ? "男子" : "女子", age, grade]
    .filter(Boolean).join(" / ");
}

function TermsText({ terms }: { terms: StandardEditionTerms | null }) {
  if (!terms) return <span>記録なし</span>;
  const source = safeSourceUrl(terms.sourceUrl);
  return <ul className="space-y-1">
    {terms.round ? <li>{terms.round}</li> : null}
    <li>同タイム {terms.tie === "allowed" ? "可" : terms.tie === "not_allowed" ? "不可" : "要確認"}</li>
    {terms.qualificationYear ? <li>指定資格級 {terms.qualificationYear}年度</li> : null}
    {terms.eligibility ? <li>{terms.eligibility}</li> : null}
    {terms.kind === "selection" ? <li>派遣標準</li> : null}
    {terms.bothCourses ? <li>短水路・長水路共通</li> : null}
    {terms.eligibilityPeriod ? <li>対象記録の期間 {terms.eligibilityPeriod.start}〜{terms.eligibilityPeriod.end}</li> : null}
    {terms.selection ? <li>{terms.selection}</li> : null}
    {source ? <li><a className="underline" href={source} target="_blank" rel="noopener noreferrer">適用条件の公式資料</a></li> : null}
  </ul>;
}

function OfficialClassText({ course, classes }: { course: RevisionScope["course"]; classes: OfficialClass[] }) {
  if (!classes.length) return <p>資料掲載値なし</p>;
  return <ul aria-label="資料掲載値" className="max-h-64 space-y-1 overflow-auto">
    {classes.map((entry) => {
      const gender = entry.gender === "M" ? "男子" : "女子";
      const applicability = entry.reference === "scope_unknown" ? gender : formatScope({ course, ...entry });
      return <li key={JSON.stringify(entry)}>
        {formatEventCodeLabel(entry.eventCode)} {applicability} {entry.label}
        {entry.timeMs === undefined ? null : ` ${formatStandardTime(formatTimeMs(entry.timeMs))}`}
        {entry.note ? <span className="block text-xs text-zinc-600">{entry.note}</span> : null}
      </li>;
    })}
  </ul>;
}

export function AdminStandardDiff({ diff }: { diff: RevisionDiff }) {
  const differences = [
    ...diff.changed.map(({ before, after }) => ({ label: "変更", scope: after, before: before.timeMs, after: after.timeMs })),
    ...diff.added.map((row) => ({ label: "追加", scope: row, before: null, after: row.timeMs })),
    ...diff.removed.map((row) => ({ label: "削除", scope: row, before: row.timeMs, after: null })),
  ];
  return (
    <div className="space-y-2">
      {diff.termsChanged?.length ? <ul className="space-y-2">
        {diff.termsChanged.map(({ course, before, after, officialClasses }) => <li key={course} className="space-y-1 rounded border border-zinc-200 p-3 text-sm">
          <p className="font-medium">{COURSE_LABELS[course]}の適用条件</p>
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><dt className="font-medium">変更前</dt><dd><TermsText terms={before} /></dd></div>
            <div><dt className="font-medium">変更後</dt><dd><TermsText terms={after} /></dd></div>
          </dl>
          {officialClasses ? <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><dt className="font-medium">資料掲載値の変更前</dt><dd><OfficialClassText course={course} classes={officialClasses.before} /></dd></div>
            <div><dt className="font-medium">資料掲載値の変更後</dt><dd><OfficialClassText course={course} classes={officialClasses.after} /></dd></div>
          </dl> : null}
        </li>)}
      </ul> : null}
      {!differences.length ? <p className="text-sm text-zinc-600">判定用の標準記録に差分はありません。</p> : <>
      <p className="text-sm">変更 {diff.changed.length}件・追加 {diff.added.length}件・削除 {diff.removed.length}件</p>
      <div role="region" aria-label="標準記録の差分" tabIndex={0} className="max-h-96 overflow-auto rounded border border-zinc-200">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-zinc-100">
            <tr>{["変更", "種目・適用条件", "変更前", "変更後"].map((title) => <th key={title} scope="col" className="whitespace-nowrap p-2">{title}</th>)}</tr>
          </thead>
          <tbody>
            {differences.map(({ label, scope, before, after }, index) => (
              <tr key={`${scope.eventCode}-${index}`} className="border-t border-zinc-200">
                <td className="whitespace-nowrap p-2">{label}</td>
                <th scope="row" className="min-w-48 p-2 font-normal">
                  {formatEventCodeLabel(scope.eventCode)}
                  <span className="block text-xs text-zinc-600">{formatScope(scope)}</span>
                </th>
                <td className="whitespace-nowrap p-2 tabular-nums">{before === null ? "—" : formatStandardTime(formatTimeMs(before))}</td>
                <td className="whitespace-nowrap p-2 tabular-nums">{after === null ? "—" : formatStandardTime(formatTimeMs(after))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>}
    </div>
  );
}
