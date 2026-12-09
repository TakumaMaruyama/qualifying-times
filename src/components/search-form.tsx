"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { AffiliationField } from "@/components/affiliation-field";
import { DisplayHelp } from "@/components/display-help";
import { SearchControls } from "@/components/search-controls";
import { readAffiliation, writeAffiliation } from "@/lib/affiliation";
import { type Gender } from "@/lib/domain";
import { COMPARE_AGE_OPTIONS } from "@/lib/compare-age";
import { readLastSearchInput, writeLastSearchInput } from "@/lib/last-search-input";
import { resultHref } from "@/lib/mns-embed";
import { buildResultQuery, type ResultConditions } from "@/lib/result-conditions";

type FormValues = Pick<ResultConditions, "gender" | "targetAges">;

const INITIAL_VALUES: FormValues = { gender: "M", targetAges: [...COMPARE_AGE_OPTIONS] };

export function SearchForm({ embedded = false, useSavedValues = false }: { embedded?: boolean; useSavedValues?: boolean } = {}) {
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(INITIAL_VALUES);
  const [ageError, setAgeError] = useState<string | null>(null);
  const [prefecture, setPrefecture] = useState<string | null>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setPrefecture(readAffiliation());
      const saved = useSavedValues ? readLastSearchInput() : null;
      if (saved) setValues({ gender: saved.gender, targetAges: saved.targetAges });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [useSavedValues]);

  const updateControls = (next: { gender: Gender; targetAges: number[] }) => {
    setValues((current) => ({ ...current, ...next }));
    if (next.targetAges.length > 0) setAgeError(null);
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (values.targetAges.length === 0) {
      setAgeError("年齢を1つ以上選択してください。");
      return;
    }
    const stored: ResultConditions = { ...values, course: "ANY" };
    writeLastSearchInput(stored);
    router.push(resultHref(buildResultQuery(stored), embedded));
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-lg border border-zinc-200 bg-white p-6">
      <AffiliationField value={prefecture} onChange={(value) => {
        setPrefecture(value);
        writeAffiliation(value);
      }} />
      <SearchControls gender={values.gender} targetAges={values.targetAges} onChange={updateControls} />
      {ageError ? <p role="alert" className="text-sm text-red-700">{ageError}</p> : null}
      <button type="submit" className="min-h-11 w-full rounded bg-blue-600 px-4 py-2 font-medium text-white outline-offset-2 hover:bg-blue-700 active:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
        検索する
      </button>
      <DisplayHelp />
    </form>
  );
}
