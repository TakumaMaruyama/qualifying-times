import Link from "next/link";

import { CheerButton } from "@/components/cheer-button";
import { HomeSearchMode } from "@/components/home-search-mode";

export default async function HomePage({ searchParams }: {
  searchParams: Promise<{ embed?: string | string[]; edit?: string | string[] }>;
}) {
  const params = await searchParams;
  const embedded = params.embed === "mns";
  return (
    <main data-mns-standards-embed={embedded || undefined} className="mx-auto min-h-screen max-w-2xl p-6">
      <h1 className={embedded ? "sr-only" : "mb-2 text-2xl font-bold"}>標準記録検索アプリ</h1>
      <div className="space-y-4">
        <CheerButton compact={embedded} />
        <HomeSearchMode embedded={embedded} editing={embedded && params.edit === "1"} />
      </div>
      {!embedded && <Link
        href="/admin/import"
        className="fixed bottom-4 right-4 text-xs text-zinc-400 transition-colors hover:text-zinc-600"
      >
        管理者ログイン
      </Link>}
    </main>
  );
}
