"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type CheerStatusResponse = { totalCount: number; hasIdentity: boolean; canCheer: boolean; today: string; refreshAfterMs: number };

const countFormatter = new Intl.NumberFormat("ja-JP");
const CHEERED_DAY_KEY = "standard_cheered_day_v1";
const CHEERED_DAY_EVENT = "standards:cheered-day";

function readCheeredDay(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(CHEERED_DAY_KEY);
    return stored && /^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored : null;
  } catch {
    return null;
  }
}

function rememberCheeredDay(today: string): string {
  let confirmedDay = today;
  try {
    const stored = readCheeredDay();
    // A delayed response from immediately before midnight must not replace today's record.
    if (stored && stored >= today) confirmedDay = stored;
    else window.localStorage.setItem(CHEERED_DAY_KEY, today);
  } catch {
    // The database still prevents duplicate votes for a retained cookie.
  }
  // Storage events only notify other documents. The initiating page can have
  // mounted a different button while this request was in flight.
  window.dispatchEvent(new CustomEvent(CHEERED_DAY_EVENT, { detail: confirmedDay }));
  return confirmedDay;
}

async function cheerRequest(method: "GET" | "PUT" | "POST") {
  const fallback = method === "POST" ? "送信できませんでした。ページを再読み込みしてください。"
    : "状態を取得できませんでした。ページを再読み込みしてください。";
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("/api/cheer", { method, cache: "no-store", signal: controller.signal });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const message = response.status === 409 && body && typeof body === "object" && "error" in body
        && typeof body.error === "string" ? body.error : fallback;
      throw new Error(message);
    }
    return method === "PUT" ? null : await response.json() as CheerStatusResponse;
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError) throw new Error(fallback);
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

async function getCheerStatus(): Promise<CheerStatusResponse | null> {
  const current = await cheerRequest("GET");
  if (current?.hasIdentity || current?.today === readCheeredDay() || !navigator.locks) return current;
  // A tab may have established the cookie while this tab was waiting for the lock.
  return navigator.locks.request("standards-cheer-cookie", async () => {
    const latest = await cheerRequest("GET");
    if (latest?.hasIdentity || latest?.today === readCheeredDay()) return latest;
    await cheerRequest("PUT");
    return cheerRequest("GET");
  });
}

export function CheerButton({ compact = false }: { compact?: boolean }) {
  const [status, setStatus] = useState<CheerStatusResponse | null>(null);
  const [cheeredDay, setCheeredDay] = useState(readCheeredDay);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const refreshAfterSubmit = useRef(false);
  const requestSequence = useRef({ latest: 0 });

  const applyCheeredDay = useCallback((day: string | null) => {
    if (day) setCheeredDay((previous) => previous && previous > day ? previous : day);
  }, []);

  const refreshStatus = useCallback(async () => {
    if (submittingRef.current) {
      refreshAfterSubmit.current = true;
      return;
    }
    const request = ++requestSequence.current.latest;
    setLoading(true);
    try {
      const current = await getCheerStatus();
      if (request !== requestSequence.current.latest) return;
      const confirmedDay = current?.hasIdentity && !current.canCheer ? rememberCheeredDay(current.today) : readCheeredDay();
      setStatus(current);
      applyCheeredDay(confirmedDay);
      setErrorMessage(current?.hasIdentity || current?.today === confirmedDay ? null : navigator.locks
        ? "Cookieを許可して、ページを再読み込みしてください。"
        : "初期設定には対応ブラウザーが必要です。ブラウザーを更新してお試しください。");
    } catch (error) {
      if (request === requestSequence.current.latest) {
        setErrorMessage(error instanceof Error ? error.message : "ページを再読み込みしてください。");
      }
    } finally {
      if (request === requestSequence.current.latest) setLoading(false);
    }
  }, [applyCheeredDay]);

  useEffect(() => {
    const requests = requestSequence.current;
    const refreshWhenVisible = () => { if (!document.hidden) void refreshStatus(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) refreshWhenVisible(); };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== CHEERED_DAY_KEY) return;
      applyCheeredDay(readCheeredDay());
      refreshWhenVisible();
    };
    const onLocalCheer = (event: Event) => applyCheeredDay((event as CustomEvent<string>).detail);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", refreshWhenVisible);
    window.addEventListener("storage", onStorage);
    window.addEventListener(CHEERED_DAY_EVENT, onLocalCheer);
    document.addEventListener("visibilitychange", refreshWhenVisible);

    void refreshStatus();
    return () => {
      requests.latest++;
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", refreshWhenVisible);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(CHEERED_DAY_EVENT, onLocalCheer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [applyCheeredDay, refreshStatus]);

  useEffect(() => {
    if (!status || !Number.isFinite(status.refreshAfterMs)) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) void refreshStatus();
    }, status.refreshAfterMs);
    return () => window.clearTimeout(timer);
  }, [status, refreshStatus]);

  const alreadyCheered = status && (status.today === cheeredDay || (status.hasIdentity && !status.canCheer));
  const enabled = status?.hasIdentity && status.canCheer && !alreadyCheered && !loading && !submitting && !errorMessage;
  const onCheerClick = async () => {
    if (!enabled || !status || submittingRef.current) return;
    if (status.today === readCheeredDay()) {
      applyCheeredDay(status.today);
      return;
    }
    submittingRef.current = true;
    const request = ++requestSequence.current.latest;
    setSubmitting(true);
    try {
      const current = await cheerRequest("POST");
      const confirmedDay = current?.hasIdentity && !current.canCheer ? rememberCheeredDay(current.today) : null;
      if (request === requestSequence.current.latest) {
        setStatus(current);
        applyCheeredDay(confirmedDay);
      }
    } catch (error) {
      if (request === requestSequence.current.latest) {
        setErrorMessage(error instanceof Error ? error.message : "送信できませんでした。");
        refreshAfterSubmit.current = true;
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      if (refreshAfterSubmit.current && request === requestSequence.current.latest) {
        refreshAfterSubmit.current = false;
        void refreshStatus();
      }
    }
  };

  const buttonLabel = submitting ? "送信中..." : alreadyCheered ? "今日は押しました"
    : loading ? "読み込み中..." : errorMessage || !status?.hasIdentity ? "現在押せません" : "頑張ろう";
  const count = status === null ? "..." : `${countFormatter.format(status.totalCount)} 回`;

  return (
    <section className={`rounded-lg border border-emerald-200 bg-emerald-50 text-zinc-900 ${compact ? "p-4" : "space-y-3 p-6"}`} aria-label="みんなの頑張り">
      {compact ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold">みんなの頑張り累計 <span className="text-emerald-700" aria-live="polite">{count}</span></p>
            <p className="text-xs text-zinc-700">1日1回、みんなで積み上げよう</p>
          </div>
          <button type="button" onClick={onCheerClick} disabled={!enabled}
            className="min-h-11 rounded bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-400">
            {buttonLabel}
          </button>
        </div>
      ) : (
        <>
          <h2 className="text-lg font-semibold">みんなの頑張り累計</h2>
          <p className="text-3xl font-bold text-emerald-700" aria-live="polite">{count}</p>
          <p className="text-sm text-zinc-700">1日1回、みんなで積み上げよう</p>
          <button type="button" onClick={onCheerClick} disabled={!enabled}
            className="min-h-11 rounded bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-400">
            {buttonLabel}
          </button>
        </>
      )}
      {errorMessage ? <p role="status" className="mt-2 text-sm text-red-700">{errorMessage}</p> : null}
    </section>
  );
}
