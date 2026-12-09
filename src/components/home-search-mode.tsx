"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

import { SearchForm } from "@/components/search-form";
import { cleanLegacySearchStorage, readLastSearchInput } from "@/lib/last-search-input";
import { JSF_QUALIFICATION_URL } from "@/lib/qualification";
import { resultHref } from "@/lib/mns-embed";
import { buildResultQuery } from "@/lib/result-conditions";

type SearchMode = "standard" | "qualification";

const MODE_LABELS: Record<SearchMode, string> = {
  standard: "標準記録検索",
  qualification: "資格級",
};

const subscribe = () => () => {};

function getStoredQuery(): string {
  const stored = readLastSearchInput();
  return stored ? buildResultQuery(stored) : "";
}

function getExplicitQuery(): string {
  const source = new URLSearchParams(window.location.search);
  const conditions = new URLSearchParams();
  for (const key of ["gender", "course", "targetAges", "compareAges"]) {
    const value = source.get(key);
    if (value !== null) conditions.set(key, value);
  }
  return conditions.toString();
}

export function HomeSearchMode({ embedded = false, editing = false }: { embedded?: boolean; editing?: boolean } = {}) {
  const router = useRouter();
  const [mode, setMode] = useState<SearchMode>("standard");
  const explicitQuery = useSyncExternalStore(subscribe, getExplicitQuery, () => "");
  const storedQuery = useSyncExternalStore(subscribe, getStoredQuery, () => "");
  const query = editing ? "" : explicitQuery || storedQuery;

  useEffect(cleanLegacySearchStorage, []);
  useEffect(() => {
    if (query) router.replace(resultHref(query, embedded));
  }, [embedded, query, router]);

  if (query) return null;

  return (
    <section className="space-y-4">
      <div className="inline-flex rounded-md border border-zinc-300 bg-white p-1">
        {(["standard", "qualification"] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            className={`rounded px-3 py-1.5 text-sm transition-colors ${
              mode === value
                ? "bg-zinc-900 text-white"
                : "text-zinc-700 hover:bg-zinc-100"
            }`}
            aria-pressed={mode === value}
          >
            {MODE_LABELS[value]}
          </button>
        ))}
      </div>

      {mode === "standard" ? (
        <SearchForm embedded={embedded} useSavedValues={editing} />
      ) : (
        <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-6">
          <h2 className="text-lg font-semibold">資格級検索（公式サイト）</h2>
          <a
            href={JSF_QUALIFICATION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700"
          >
            日本水泳連盟で最新の資格級を見る
          </a>
        </div>
      )}
    </section>
  );
}
