import { COMPARE_AGE_MAX_BUCKET, COMPARE_AGE_MIN } from "@/lib/compare-age";
import { compareEventCode, formatEventCodeLabelLines } from "@/lib/event";
import type { OfficialStandardRow } from "@/lib/official-standards";
import { formatStandardTime, safeSourceUrl, standardScopeLabel, type SearchMeetResult } from "@/lib/standard-presentation";

export type TablePart = { label: string; meet?: SearchMeetResult };

function officialRows(meet: SearchMeetResult): OfficialStandardRow[] {
  return meet.official_rows ?? meet.items.map((item) => ({
    event_code: item.event_code,
    age_min: item.age === COMPARE_AGE_MIN ? 0 : item.age,
    age_max: item.age === COMPARE_AGE_MAX_BUCKET ? 120 : item.age,
    grade_min: null,
    grade_max: null,
    region: null,
    time: item.time,
    status: item.status,
    source_note: item.age_range ? `対象 ${item.age_range}` : undefined,
  }));
}

type Column = {
  label: string;
  rows: OfficialStandardRow[];
  held?: boolean;
  showScopes?: boolean;
  commonScope?: string;
  meet?: SearchMeetResult;
  printedSource?: string;
};

function scopeOrder(left: OfficialStandardRow, right: OfficialStandardRow) {
  if ((left.class_label === "CS") !== (right.class_label === "CS")) return left.class_label === "CS" ? 1 : -1;
  return left.age_min - right.age_min || left.age_max - right.age_max
    || (left.grade_min ?? 0) - (right.grade_min ?? 0) || (left.grade_max ?? 0) - (right.grade_max ?? 0);
}

function printedSource(meet: SearchMeetResult) {
  if (meet.meet_name !== "コナミオープン水泳競技大会" || meet.meet_season !== 2026) return undefined;
  const source = safeSourceUrl(meet.terms?.sourceUrl);
  if (!source) return undefined;
  const url = new URL(source);
  url.hash = "page=3";
  return url.href;
}

function standardColumns(parts: TablePart[], compareCategories: boolean): Column[] {
  if (compareCategories) {
    return parts.map(({ label, meet }) => {
      const rows = meet ? officialRows(meet) : [];
      const scopes = new Set(rows.map((row) => standardScopeLabel(row, meet)));
      const commonScope = scopes.size === 1 ? [...scopes][0] : undefined;
      return { label, held: meet?.status === "held", rows, meet, commonScope, showScopes: scopes.size > 1 };
    });
  }
  const columns = new Map<string, Column>();
  for (const { label, meet } of parts) {
    if (!meet) continue;
    const rows = officialRows(meet).map((row) => label === "CS" ? { ...row, class_label: "CS" } : row);
    if (!rows.length && meet.status === "held" && label) columns.set(label, { label, rows: [], held: true });
    for (const row of rows.sort(scopeOrder)) {
      const scope = standardScopeLabel(row, meet) || "標準記録";
      const column = columns.get(scope);
      if (column) column.rows.push(row);
      else columns.set(scope, {
        label: scope, rows: [row], held: meet.status === "held", printedSource: printedSource(meet),
      });
    }
  }
  return [...columns.values()];
}

function StandardValue({ row, held, source }: { row: OfficialStandardRow; held?: boolean; source?: string }) {
  if (held || row.status === "held") return <span className="text-xs font-semibold text-amber-900">訂正確認中</span>;
  const printed = row.reference === "printed";
  const condition = row.status === "review" || row.qualification === "review";
  const time = row.time ? formatStandardTime(row.time) : null;
  return <span className={`block whitespace-nowrap ${condition || printed ? "text-amber-900" : ""}`}>
    {time ? <>{time}{printed ? (source
      ? <a href={source} target="_blank" rel="noopener noreferrer" aria-label="公式資料3ページ（原本表記・要確認）"
          className="ml-0.5 inline-flex min-w-5 items-center justify-center rounded text-xs underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-blue-600">※</a>
      : <sup className="ml-0.5" aria-label="原本表記・要確認">※</sup>) : null}</>
      : condition ? <span className="text-xs font-medium">要確認</span>
        : <span aria-label="標準記録なし">—</span>}
  </span>;
}

export function StandardsTable({ name, caption, parts, compareCategories, splitJoEvents }: {
  name: string;
  caption: string;
  parts: TablePart[];
  compareCategories: boolean;
  splitJoEvents: boolean;
}) {
  const columns = standardColumns(parts, compareCategories);
  const events = [...new Set(columns.flatMap(({ rows }) => rows.map((row) => row.event_code)))].sort(compareEventCode);
  const hasPrintedValues = columns.some(({ held, rows }) => !held && rows.some((row) => row.status !== "held" && row.reference === "printed"));
  if (!events.length) return null;
  // JO長距離とリレーは年齢区分が個人の他種目と異なる。
  const eventSections = splitJoEvents ? [
    { label: "", events: events.filter((event) => !["FR_800", "FR_1500"].includes(event) && !/^[FM]RR_/.test(event)) },
    { label: "長距離", events: events.filter((event) => ["FR_800", "FR_1500"].includes(event)) },
    { label: "50mリレー", events: events.filter((event) => /^[FM]RR_\d+X50$/.test(event)) },
    { label: "100mリレー", events: events.filter((event) => /^[FM]RR_\d+X100$/.test(event)) },
    { label: "その他のリレー", events: events.filter((event) => /^[FM]RR_/.test(event) && !/X(?:50|100)$/.test(event)) },
  ].filter((section) => section.events.length) : [{ label: "", events }];

  return <>
    {eventSections.map((section) => {
      const scopedColumns = splitJoEvents ? columns.filter(({ rows, held }) => held || rows.some((row) => section.events.includes(row.event_code))) : columns;
      const suffix = section.label ? `・${section.label}` : "";
      return <div key={section.label} role="region" aria-label={`${name}${suffix}の記録表（横にスクロールできます）`} tabIndex={0}
      className="max-w-full overflow-x-auto overscroll-x-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600">
      <table className="w-full border-separate border-spacing-0 text-sm tabular-nums">
        <caption className="sr-only">{caption}{suffix}</caption>
        <thead>
          <tr className="bg-zinc-50 text-xs text-zinc-700">
            <th scope="col" className="sticky left-0 z-10 min-w-27 border-b border-r border-zinc-200 bg-zinc-50 px-3 py-2.5 text-left">種目</th>
            {scopedColumns.map(({ label, rows, commonScope }) => <th scope="col" key={label} className="min-w-20 border-b border-zinc-200 bg-zinc-50 px-3 py-2.5 text-right">
              <span className="inline-block whitespace-nowrap">{label}</span>
              {commonScope && !label.includes(commonScope) ? <span className="block whitespace-nowrap text-[11px] font-normal text-zinc-600">{commonScope}</span> : null}
              {rows.some((row) => row.reference === "scope_unknown") ? <span className="block whitespace-nowrap text-[11px] font-normal text-amber-900">参考・対象年齢未記載</span> : null}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {section.events.map((eventCode) => <tr key={eventCode} className="group">
            <th scope="row" className="sticky left-0 z-10 border-b border-r border-zinc-100 bg-white px-3 py-2.5 text-left text-xs font-medium group-even:bg-zinc-50">
              {formatEventCodeLabelLines(eventCode).map((line) => {
                const individual = /^(\d+m)(.+)$/.exec(line);
                return <span key={line} className="block">
                  {individual ? <>{individual[1]}<wbr /><span className="whitespace-nowrap">{individual[2]}</span></> : line}
                </span>;
              })}
            </th>
            {scopedColumns.map(({ label, rows, held, meet, showScopes, printedSource }) => {
              const values = rows.filter((row) => row.event_code === eventCode);
              return <td key={label} className="border-b border-zinc-100 px-3 py-2.5 text-right align-top font-semibold group-even:bg-zinc-50">
                {values.length ? values.map((row) => {
                  const scope = standardScopeLabel(row, meet);
                  return <div key={scope} className="whitespace-nowrap [&+div]:mt-1">
                    {showScopes && scope && !label.includes(scope) ? <span className="text-xs font-normal text-zinc-600">{scope}</span> : null}
                    <StandardValue row={row} held={held} source={printedSource} />
                  </div>;
                }) : held ? <span className="text-xs font-semibold text-amber-900">訂正確認中</span>
                  : <span aria-label="標準記録なし">—</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>;
    })}
    {hasPrintedValues ? <p className="px-3 py-2 text-xs text-amber-900">※ 原本表記。適用は主催者に要確認。</p> : null}
  </>;
}
