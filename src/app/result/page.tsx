import { Suspense } from "react";

import { CheerButton } from "@/components/cheer-button";
import { ResultClient } from "@/components/result-client";

export default async function ResultPage({ searchParams }: {
  searchParams: Promise<{ embed?: string | string[] }>;
}) {
  const embedded = (await searchParams).embed === "mns";
  return (
    <main data-mns-standards-embed={embedded || undefined} className="mx-auto min-h-screen max-w-4xl p-6">
      <div className="mb-5">
        <CheerButton compact />
      </div>
      <Suspense fallback={<p>読み込み中...</p>}>
        <ResultClient embedded={embedded} />
      </Suspense>
    </main>
  );
}
