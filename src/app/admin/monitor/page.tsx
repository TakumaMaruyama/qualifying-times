import Link from "next/link";
import { z } from "zod";

import { AdminMonitorClient } from "@/components/admin-monitor-client";

const uuid = z.uuid();

export default async function AdminMonitorPage({ searchParams }: { searchParams: Promise<{ edition?: string; revision?: string }> }) {
  const params = await searchParams;
  const edition = uuid.safeParse(params.edition);
  const revision = uuid.safeParse(params.revision);

  return (
    <main className="mx-auto min-h-screen max-w-5xl space-y-5 p-6">
      <nav className="flex flex-wrap gap-5 text-sm">
        <Link href="/" className="underline underline-offset-2">トップページ</Link>
        <Link href="/admin/import" className="underline underline-offset-2">管理者ログイン・手動取り込み</Link>
      </nav>
      <h1 className="text-2xl font-bold">標準記録の監視・確認</h1>
      <AdminMonitorClient initialEdition={edition.success ? edition.data : ""} initialRevision={revision.success ? revision.data : ""} />
    </main>
  );
}
