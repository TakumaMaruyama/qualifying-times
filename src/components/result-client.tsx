"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";

import { AffiliationField } from "@/components/affiliation-field";
import { DisplayHelp } from "@/components/display-help";
import { SearchControls } from "@/components/search-controls";
import { SearchExtras } from "@/components/search-extras";
import { StandardsResults, resolveAvailablePreferences, type StandardsSearchResponse } from "@/components/standards-results";
import { formatGrade, readAffiliation, writeAffiliation } from "@/lib/affiliation";
import { formatCourseStandardRecordLabel } from "@/lib/course-label";
import { JSF_QUALIFICATION_URL } from "@/lib/qualification";
import { buildResultQuery, parseResultConditions, type ResultConditions } from "@/lib/result-conditions";
import { readLastSearchInput, readSearchHistory, upsertSearchHistory, writeLastSearchInput, type SearchHistoryItem, type StoredSearchInput } from "@/lib/search-history";
import { readViewPreferences, writeViewPreferences } from "@/lib/standard-view-preferences";

const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;
const REFRESH_INTERVAL_MS = 30_000;
const SEARCH_TIMEOUT_MS = 15_000;
const SEARCH_ERROR = "最新の標準記録を確認できませんでした。通信状況を確認して、もう一度お試しください。";

function replaceQuery(query: string) {
  // Next.js synchronizes native history changes with useSearchParams, without navigation or scrolling.
  window.history.replaceState(null, "", `/result?${query}`);
}

export function ResultClient() {
  const params = useSearchParams();
  const hydrated = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
  if (!hydrated) return <p role="status">読み込み中...</p>;
  return <ResultSearch query={params.toString()} onQueryChange={replaceQuery} />;
}

type SearchResponse = { key: string; attempt: number } & (
  | { data: StandardsSearchResponse; error?: never }
  | { data?: never; error: string }
);

export function ResultSearch({ query, onQueryChange }: { query: string; onQueryChange: (query: string) => void }) {
  const [savedInput] = useState(readLastSearchInput);
  const { conditions, error: conditionError } = useMemo(() => parseResultConditions(query, savedInput), [query, savedInput]);
  const [playerName, setPlayerName] = useState(() => savedInput && buildResultQuery(savedInput) === buildResultQuery(conditions) ? savedInput.playerName : "");
  const nameRef = useRef(playerName);
  const [history, setHistory] = useState(readSearchHistory);
  const [preferences, setPreferences] = useState(readViewPreferences);
  const [prefecture, setPrefecture] = useState(readAffiliation);
  const [gradeSelection, setGradeSelection] = useState<{ age: number; grade: number } | null>(null);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [attempt, setAttempt] = useState(0);
  const singleAge = conditions.targetAges.length === 1 ? conditions.targetAges[0] : undefined;
  const grade = gradeSelection?.age === singleAge ? gradeSelection?.grade ?? null : null;
  const requestKey = JSON.stringify({ ...conditions, season: null, prefecture, grade });
  const valid = !conditionError && conditions.targetAges.length > 0;
  const currentResponse = online && valid && response?.key === requestKey && response.attempt === attempt ? response : null;

  useEffect(() => { writeViewPreferences(preferences); }, [preferences]);

  useEffect(() => {
    if (!query && savedInput) onQueryChange(buildResultQuery(savedInput));
  }, [query, savedInput, onQueryChange]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => {
      setOnline(false);
      setResponse(null);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!valid || !online) return;
    let controller: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let loading = false;
    let recorded = false;
    let cancelled = false;
    const payload = JSON.parse(requestKey) as ResultConditions & { season: null };
    const storedInput = (): StoredSearchInput => ({ gender: payload.gender, course: payload.course, targetAges: payload.targetAges, season: "", playerName: nameRef.current });
    writeLastSearchInput(storedInput());

    const fetchRecords = async () => {
      if (loading || !navigator.onLine) return;
      const request = new AbortController();
      controller = request;
      loading = true;
      timeout = setTimeout(() => {
        request.abort();
        loading = false;
        setResponse({ key: requestKey, attempt, error: SEARCH_ERROR });
      }, SEARCH_TIMEOUT_MS);
      try {
        const result = await fetch("/api/search", {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: requestKey,
          signal: request.signal,
        });
        if (!result.ok) throw new Error("Search failed");
        const data = await result.json() as StandardsSearchResponse;
        if (request.signal.aborted || cancelled) return;
        setResponse({ key: requestKey, attempt, data });
        setPreferences((previous) => resolveAvailablePreferences(previous, data, prefecture));
        if (!recorded) {
          recorded = true;
          writeLastSearchInput(storedInput());
          setHistory(upsertSearchHistory(storedInput()));
        }
      } catch {
        if (request.signal.aborted || cancelled) return;
        setResponse({ key: requestKey, attempt, error: SEARCH_ERROR });
      } finally {
        if (controller === request) {
          clearTimeout(timeout);
          loading = false;
        }
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "hidden") void fetchRecords();
    };
    void fetchRecords();
    const timer = setInterval(refreshWhenVisible, REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      controller?.abort();
      clearTimeout(timeout);
      clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [requestKey, valid, attempt, online, prefecture]);

  const changeConditions = (next: ResultConditions) => onQueryChange(buildResultQuery(next));
  const changeName = (name: string) => {
    nameRef.current = name;
    setPlayerName(name);
  };
  const saveName = () => {
    if (!valid) return;
    const input = { ...conditions, playerName: nameRef.current, season: "" };
    writeLastSearchInput(input);
    if (currentResponse?.data) setHistory(upsertSearchHistory(input));
  };
  const selectHistory = (item: SearchHistoryItem) => {
    changeName(item.playerName);
    writeLastSearchInput({ ...item, season: "" });
    setHistory(upsertSearchHistory({ ...item, season: "" }));
    changeConditions({ gender: item.gender, course: item.course, targetAges: item.targetAges });
  };

  return (
    <div className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">標準記録</h1>
        <a href={JSF_QUALIFICATION_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm text-zinc-600 underline underline-offset-4">資格級（公式）</a>
      </header>
      <section aria-label="検索条件" className="rounded-lg border border-zinc-200 bg-white p-4">
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <AffiliationField value={prefecture} onChange={(value) => {
            setPrefecture(value);
            writeAffiliation(value);
          }} />
          {singleAge !== undefined ? (
            <label className="block space-y-1 text-sm font-medium">
              <span>学年（大会時点）</span>
              <select className="block min-h-11 w-full rounded border border-zinc-300 bg-white px-3"
                value={grade ?? ""} onChange={(event) => setGradeSelection(event.currentTarget.value
                  ? { age: singleAge, grade: Number(event.currentTarget.value) }
                  : null)}>
                <option value="">未選択</option>
                {Array.from({ length: 13 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{formatGrade(value)}</option>)}
              </select>
            </label>
          ) : null}
        </div>
        <SearchControls gender={conditions.gender} targetAges={conditions.targetAges} onChange={(next) => changeConditions({ ...conditions, ...next })} />
        {conditions.course !== "ANY" ? <p className="mt-3 text-sm text-zinc-600">
          {formatCourseStandardRecordLabel(conditions.course)}で絞り込み中
          <button type="button" className="ml-3 min-h-11 text-zinc-900 underline" onClick={() => changeConditions({ ...conditions, course: "ANY" })}>すべて表示</button>
        </p> : null}
      </section>
      {conditionError ? <p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{conditionError}</p> : null}
      {!conditionError && !valid ? <p role="status" className="rounded-lg border border-zinc-200 bg-white p-5 text-sm text-zinc-600">年齢を1つ以上選ぶと、標準記録を表示します。</p> : null}
      {valid && !online ? <p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">要確認。オフラインのため、最新の標準記録を表示できません。</p> : null}
      {valid && online && !currentResponse ? <p role="status" className="py-4 text-sm text-zinc-600">標準記録を読み込み中...</p> : null}
      {currentResponse?.error ? <div role="alert" className="space-y-3 rounded-lg bg-red-50 p-4 text-sm text-red-800">
        <p>{currentResponse.error}</p>
        <button type="button" onClick={() => setAttempt((value) => value + 1)} className="min-h-11 rounded border border-red-300 bg-white px-4 py-2 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">再試行する</button>
      </div> : null}
      {currentResponse?.data ? <StandardsResults key={requestKey} data={currentResponse.data} prefecture={prefecture} preferences={preferences} onPreferencesChange={setPreferences} /> : null}
      <SearchExtras playerName={playerName} onPlayerNameChange={changeName} onPlayerNameCommit={saveName} history={history} onHistorySelect={selectHistory} />
      <DisplayHelp />
      <footer className="text-right"><Link href="/admin/import" className="inline-flex min-h-11 items-center text-xs text-zinc-500 underline underline-offset-4">管理者ログイン</Link></footer>
    </div>
  );
}
