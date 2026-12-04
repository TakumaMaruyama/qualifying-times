"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

import { AdminStandardDiff, formatScope } from "@/components/admin-standard-diff";
import type { MonitorEditionDetail, MonitorOverview } from "@/lib/admin-monitor-types";
import { formatRegion } from "@/lib/affiliation";
import { formatEventCodeLabel } from "@/lib/event";
import { formatConfirmationDate, safeSourceUrl } from "@/lib/standard-presentation";

const CARD = "space-y-3 rounded-lg border border-zinc-200 bg-white p-4";
const BUTTON = "min-h-11 rounded border border-zinc-300 bg-white px-3 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50";
const FIELD = "block min-h-11 w-full rounded border border-zinc-300 bg-white px-3 text-sm";
const STATUS_LABELS: Record<string, string> = {
  ok: "正常", late: "監視が遅れています", never: "未実行", error: "確認失敗",
  pending: "確認待ち", unknown: "未確認", unchanged: "変更なし", changed: "変更あり",
  baseline: "初回取得", healthy: "正常", failed: "失敗", warning: "要確認",
  needs_review: "要確認", candidate: "候補あり", published: "公開済み",
  queued: "実行待ち", running: "確認中", manual: "手動確認", review: "要確認", validated: "照合済み", staged: "承認待ち",
  unconnected: "週次監視は本番に未接続", unavailable: "週次監視の状態を取得できません", scheduled: "週次巡回を待機中",
  incomplete: "今週の巡回は一部未確認", missed: "月曜10時までに今週の巡回が完了しませんでした",
  sent: "通知済み", retry: "通知を再試行中", skipped: "通知対象外", disabled: "通知未設定",
};
const REVISION_STATUS = { candidate: "承認待ち", published: "公開履歴", withdrawn: "取下げ済み" };
const ORIGIN_LABELS: Record<string, string> = { monitor: "自動監視", manual: "手動確認", legacy: "従来データ", bootstrap: "初期取込" };
const MODE_LABELS: Record<string, string> = { shadow: "シャドー運転", watch: "監視のみ", eligible: "条件付き自動公開" };

type EditionAction = "publish" | "withdraw" | "rollback" | "hold" | "hold-differences" | "hold-rows" | "release";
const ACTION_LABELS: Record<EditionAction, string> = {
  publish: "承認して公開",
  withdraw: "取下げ",
  rollback: "この版に戻す",
  hold: "全体を緊急保留",
  "hold-differences": "差分を緊急保留",
  "hold-rows": "選択した記録を緊急保留",
  release: "保留を解除",
};

function statusLabel(value: string) {
  return STATUS_LABELS[value] ?? value;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (response.status === 401) throw new Error("unauthorized");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "監視情報を読み込めませんでした。");
  return body as T;
}

function OfficialLink({ title, url }: { title: string; url: string | null }) {
  const href = safeSourceUrl(url);
  return href ? <a className="break-words underline underline-offset-2" href={href} target="_blank" rel="noopener noreferrer">{title}</a> : <span>{title}</span>;
}

function ArchiveLinks({ artifacts }: { artifacts: MonitorOverview["sources"][number]["artifacts"] }) {
  if (!artifacts.length) return null;
  return <details className="text-sm">
    <summary className="min-h-8 cursor-pointer text-zinc-700">取得した原本</summary>
    <ul className="space-y-2">
      {artifacts.map((artifact) => <li key={artifact.archiveUrl} className="space-y-1 rounded bg-zinc-50 p-2">
        <OfficialLink title={artifact.title} url={artifact.url} />
        <p>{formatConfirmationDate(artifact.observedAt)}・<a className="underline" href={artifact.archiveUrl}>保存した原本を取得</a></p>
        <p className="break-all font-mono text-xs text-zinc-600">SHA-256 {artifact.sha256}</p>
      </li>)}
    </ul>
  </details>;
}

function RevisionPanel({ detail, busy, onAction }: {
  detail: MonitorEditionDetail;
  busy: boolean;
  onAction: (action: EditionAction, reason: string, rowIds: string[]) => void;
}) {
  const { edition, revision } = detail;
  const [action, setAction] = useState<EditionAction | "">("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [rowFilter, setRowFilter] = useState("");
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const active = revision?.id === edition.activeRevisionId;
  const hasDifferences = Boolean(revision && (
    revision.diff.added.length || revision.diff.changed.length || revision.diff.removed.length || revision.diff.termsChanged?.length
  ));
  const canApprove = revision?.status === "candidate" && (revision.rowCount > 0 || revision.diff.removed.length > 0)
    && revision.evidence.some((source) => source.official && (!hasDifferences || !source.inherited));
  const actions: EditionAction[] = [];
  if (canApprove) actions.push("publish");
  if (revision?.status === "published" && !active) actions.push("rollback");
  if (revision && revision.status !== "withdrawn") actions.push("withdraw");
  if (!edition.held || edition.holdScopes) {
    if (edition.displayRevisionId && hasDifferences) actions.push("hold-differences");
    if (detail.holdRows.length) actions.push("hold-rows");
  }
  if (edition.displayRevisionId && (!edition.held || edition.holdScopes)) actions.push("hold");
  if (edition.held && edition.activeRevisionId) actions.push("release");
  const needsConfirmation = action === "publish" || action === "rollback" || action === "release";
  const ready = action && reason.trim() && (!needsConfirmation || confirmed) && (action !== "hold-rows" || selectedRows.length > 0);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (action && ready && actions.includes(action)) onAction(action, reason.trim(), selectedRows);
  };

  return (
    <div className="space-y-4">
      {edition.held ? <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">
        確認中・{edition.holdScopes ? `差分 ${edition.holdScopes.length}件を保留` : "大会版全体を保留"}
        {edition.holdReason ? `（${edition.holdReason}）` : ""}
      </p> : null}
      {revision ? <>
        <p className="text-sm text-zinc-700">{active ? "現在の公開版" : REVISION_STATUS[revision.status]}・{ORIGIN_LABELS[revision.origin] ?? revision.origin}・{formatConfirmationDate(revision.createdAt)}</p>
        {revision.effectiveOn ? <p className="text-sm">適用日 {revision.effectiveOn}</p> : null}
        {revision.reason && (revision.origin === "manual" || revision.origin === "monitor") ? <p className="text-sm">{revision.reason}</p> : null}
        <h3 className="font-semibold">公式原本</h3>
        {revision.evidence.length ? <ul className="space-y-2 text-sm">
          {revision.evidence.map((source) => (
            <li key={source.id} className="space-y-1 rounded border border-zinc-200 p-3">
              <OfficialLink title={source.title} url={source.url} />
              <p className="text-xs text-zinc-600">
                {source.observedAt ? `取得 ${formatConfirmationDate(source.observedAt)} ` : ""}
                {source.recordedAt ? `登録 ${formatConfirmationDate(source.recordedAt)} ` : ""}
                {source.verifiedAt || source.confirmedOn ? `照合 ${formatConfirmationDate(source.verifiedAt ?? source.confirmedOn)} ` : ""}
                {source.pages?.length ? `参照ページ ${source.pages.join(", ")} ` : ""}
                {source.inherited ? "既存版から引継ぎ" : ""}
              </p>
              {source.saved ? <a className="underline" href={`/api/admin/monitor/evidence?${new URLSearchParams({ editionId: edition.id, revisionId: revision.id, evidenceId: source.id })}`}>
                {source.official ? "保存した原本を取得" : "取込ファイルを取得"}
              </a> : null}
              {source.sha256 ? <p className="break-all font-mono text-xs text-zinc-600">SHA-256 {source.sha256}</p> : null}
            </li>
          ))}
        </ul> : <p className="text-sm text-amber-900">参照できる原本がありません。</p>}
        {revision.status === "candidate" && !revision.evidence.some((source) => source.verified) ? (
          <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">公式原本を開き、適用条件とすべての差分を照合してください。読み取れない場合は保留を続け、確認できた値から手動で候補を作成できます。</p>
        ) : null}
        {revision.status === "candidate" && hasDifferences && !revision.evidence.some((source) => source.official && !source.inherited) ? (
          <p className="text-sm text-amber-900">変更を照合できる公式URLまたは原本を添えて、候補を作成してください。</p>
        ) : null}
        <h3 className="font-semibold">{active ? "公開時の差分" : "現在の公開値との差分"}</h3>
        <AdminStandardDiff diff={revision.diff} />
      </> : <p className="text-sm text-zinc-600">確認できる版がありません。</p>}

      <Link href="/admin/import" className="text-sm underline underline-offset-2">原本から手動で版候補を作成する</Link>
      {actions.length ? <form onSubmit={submit} className="space-y-3 border-t border-zinc-200 pt-4">
        <label className="block space-y-1 text-sm">
          <span>公開・保留操作</span>
          <select className={FIELD} value={action} onChange={(event) => {
            setAction(event.currentTarget.value as EditionAction | "");
            setConfirmed(false);
          }}>
            <option value="">操作を選択</option>
            {actions.map((value) => <option key={value} value={value}>{value === "withdraw" && revision?.status === "candidate" ? "承認せず候補を取り下げる" : ACTION_LABELS[value]}</option>)}
          </select>
        </label>
        {action ? <>
          {action === "hold-rows" ? <fieldset className="space-y-2">
            <legend className="text-sm font-medium">公開値から保留対象を選択</legend>
            <label className="block text-sm">種目・適用条件で絞り込み
              <input className={FIELD} value={rowFilter} onChange={(event) => setRowFilter(event.currentTarget.value)} />
            </label>
            <ul className="max-h-56 divide-y divide-zinc-200 overflow-y-auto rounded border border-zinc-200 px-2">
              {detail.holdRows.map((row) => {
                const label = `${formatEventCodeLabel(row.eventCode)} / ${formatScope(row)}`;
                if (!label.includes(rowFilter.trim())) return null;
                return <li key={row.id}>
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" checked={selectedRows.includes(row.id)} onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelectedRows((rows) => checked ? [...rows, row.id] : rows.filter((id) => id !== row.id));
                    }} />
                    {label}
                  </label>
                </li>;
              })}
            </ul>
            <p className="text-sm">{selectedRows.length}件を選択中</p>
          </fieldset> : null}
          <label className="block space-y-1 text-sm">
            <span>操作の理由</span>
            <textarea className={`${FIELD} py-2`} rows={2} value={reason} onChange={(event) => setReason(event.currentTarget.value)} maxLength={1000} required />
          </label>
          {needsConfirmation ? <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} />
            公式原本と適用条件を照合しました
          </label> : null}
          <button type="submit" className={BUTTON} disabled={busy || !ready}>{ACTION_LABELS[action]}を実行</button>
        </> : null}
      </form> : null}
    </div>
  );
}

export function AdminMonitorClient({ initialEdition, initialRevision }: { initialEdition: string; initialRevision: string }) {
  const [overview, setOverview] = useState<MonitorOverview | null>(null);
  const [detail, setDetail] = useState<MonitorEditionDetail | null>(null);
  const [editionId, setEditionId] = useState(initialEdition);
  const [revisionId, setRevisionId] = useState(initialRevision);
  const [overviewError, setOverviewError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const editionVersion = overview?.editions.find(({ id }) => id === editionId)?.version;

  useEffect(() => {
    const controller = new AbortController();
    let sequence = 0;
    const load = async () => {
      const current = ++sequence;
      try {
        const data = await request<MonitorOverview>("/api/admin/monitor", { signal: controller.signal });
        if (!controller.signal.aborted && current === sequence) {
          setOverview(data);
          setOverviewError("");
        }
      } catch (error) {
        if (!controller.signal.aborted && current === sequence) setOverviewError((error as Error).message);
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, 30_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!editionId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ editionId });
    if (revisionId) params.set("revisionId", revisionId);
    void request<MonitorEditionDetail>(`/api/admin/monitor?${params}`, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          setDetail(value);
          setDetailError("");
        }
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setDetailError(error.message);
      });
    return () => controller.abort();
  }, [editionId, revisionId, editionVersion, refresh]);

  const openEdition = (id: string, revision = "") => {
    setEditionId(id);
    setRevisionId(revision);
    setDetail(null);
    setDetailError("");
  };

  const doAction = async (body: object | undefined, pending: string, success: string, url = "/api/admin/monitor") => {
    setBusy(pending);
    setActionError("");
    setNotice("");
    try {
      const result = await request<{ status?: string; outcome?: string }>(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const outcome = result.status === "in_progress" ? "確認を実行中です。"
        : result.status === "queued" ? "確認を開始しました。経過は監視一覧で確認できます。"
        : result.status === "busy" ? "通知を送信中です。"
        : result.status === "deferred" ? "未送信の通知は、日本時間09:00以降の次の配信機会を待ちます。"
        : result.status === "pending" ? "未送信の通知が残っています。時間をおいて再試行できます。"
        : result.status === "disabled" ? "通知先が設定されていません。"
        : success;
      if (result.outcome === "failed") setActionError("公式資料を取得できませんでした。監視一覧で対象の状態をご確認ください。");
      else setNotice(outcome);
    } catch (error) {
      const message = (error as Error).message;
      setActionError(message === "unauthorized" ? "管理者としてログインし直してください。" : message);
    } finally {
      setBusy("");
      setRefresh((value) => value + 1);
    }
  };

  const changeEdition = (action: EditionAction, reason: string, rowIds: string[]) => {
    if (!detail) return;
    const common = { editionId: detail.edition.id, expectedVersion: detail.edition.version, reason };
    const selectedRevision = detail.revision?.id;
    const body = action === "hold" ? { ...common, action, held: true }
      : action === "hold-differences" ? { ...common, action: "hold", held: true, revisionId: selectedRevision }
      : action === "hold-rows" ? { ...common, action: "hold", held: true, rowIds }
      : action === "release" ? { ...common, action: "hold", held: false, confirmed: true }
      : { ...common, action, revisionId: selectedRevision, confirmed: true };
    void doAction(body, "edition", "操作を反映しました。");
  };

  if (overviewError === "unauthorized") {
    return <p className={CARD}>監視を確認するには、<Link href="/admin/import" className="underline">管理者としてログイン</Link>してください。</p>;
  }

  const sources = overview?.sources ?? [];
  const activeDetail = detail?.edition.id === editionId
    && (!revisionId || detail.revision?.id === revisionId) ? detail : null;

  return (
    <div className="space-y-5">
      {overviewError ? <p role="alert" className="text-red-800">{overviewError}</p> : null}
      {actionError ? <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{actionError}</p> : null}
      {notice ? <p role="status" className="rounded bg-green-50 p-3 text-green-900">{notice}</p> : null}
      {!overview && !overviewError ? <p role="status">監視状況を読み込み中…</p> : null}
      {overview ? <>
        <section className={CARD}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-lg font-semibold">監視状況</h2>
            <button type="button" className={BUTTON} onClick={() => setRefresh((value) => value + 1)}>状態を再読込</button>
          </div>
          <p className={`font-medium ${overview.health.status === "ok" ? "text-green-800" : "text-amber-900"}`}>
            {overview.health.status === "ok" ? `今週の巡回は完了${overview.health.completedLate ? "（締切後）" : ""}` : statusLabel(overview.health.status)}
          </p>
          <p className="text-sm text-zinc-600">Codex／Dotの巡回予定 毎週月曜 09:00・当日 10:00 締切（日本時間）</p>
          <p className="text-sm text-zinc-600">本番巡回の最終実行 {formatConfirmationDate(overview.health.lastRunAt)} ／ 最終成功 {formatConfirmationDate(overview.health.lastSuccessAt)}</p>
          <p className="text-sm text-zinc-600">外部への例外通知 {overview.notificationConfigured ? "送信先を設定済み" : "送信先未設定"}</p>
        </section>

        <section className={CARD}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">通知・異常</h2>
            {overview.notificationConfigured && overview.alerts.some(({ notificationStatus }) => notificationStatus !== "sent") ? (
              <button type="button" className={BUTTON} disabled={Boolean(busy)}
                onClick={() => void doAction({ action: "retry_notifications" }, "notifications", "未送信の通知を確認しました。")}>
                未送信の通知を再送
              </button>
            ) : null}
          </div>
          {overview.alerts.length ? <ul className="divide-y divide-zinc-200">
            {overview.alerts.map((alert) => <li key={alert.id} className="space-y-1 py-2 text-sm">
              <p className="font-medium">{sources.find(({ id }) => id === alert.sourceId)?.title ?? alert.sourceId}・{statusLabel(alert.notificationStatus)}</p>
              <p>{alert.message}</p>
              <p className="text-xs text-zinc-600">{formatConfirmationDate(alert.createdAt)}</p>
              <ArchiveLinks artifacts={alert.artifacts ?? []} />
              <button type="button" className={BUTTON} disabled={Boolean(busy)}
                onClick={() => void doAction(undefined, alert.id, "通知を確認済みにしました。", `/api/admin/monitor/alerts/${alert.id}/acknowledge`)}>
                {alert.artifacts?.length ? "この原本を確認済みにする" : "通知を確認済みにする"}
              </button>
            </li>)}
          </ul> : <p className="text-sm text-zinc-600">通知・異常はありません。</p>}
        </section>

        <section className={CARD} id="edition">
          <h2 className="text-lg font-semibold">大会版の確認</h2>
          <label className="block space-y-1 text-sm">
            <span>大会・年度</span>
            <select className={FIELD} value={editionId} onChange={(event) => openEdition(event.currentTarget.value)}>
              <option value="">大会版を選択</option>
              {overview.editions.map((edition) => (
                <option key={edition.id} value={edition.id}>
                  {edition.season}年度 {edition.name}{edition.round ? `・${edition.round}` : ""}{edition.district ? `（${formatRegion(`district:${edition.district}`)}）` : ""}{edition.venue ? `・${edition.venue}` : ""}
                </option>
              ))}
            </select>
          </label>
          {detailError ? <p role="alert" className="text-sm text-red-800">{detailError}</p> : null}
          {editionId && !activeDetail && !detailError ? <p role="status" className="text-sm">大会版を読み込み中…</p> : null}
          {activeDetail ? <>
            <label className="block space-y-1 text-sm">
              <span>変更版</span>
              <select className={FIELD} value={revisionId || activeDetail.revision?.id || ""} onChange={(event) => openEdition(editionId, event.currentTarget.value)}>
                <option value="">変更版を選択</option>
                {activeDetail.revisions.map((revision) => <option key={revision.id} value={revision.id}>
                  {revision.id === activeDetail.edition.activeRevisionId ? "現在の公開版" : REVISION_STATUS[revision.status]}
                  {"・"}{formatConfirmationDate(revision.createdAt)}{"・"}{ORIGIN_LABELS[revision.origin] ?? revision.origin}
                </option>)}
              </select>
            </label>
            <RevisionPanel key={`${activeDetail.edition.version}:${activeDetail.revision?.id}`} detail={activeDetail} busy={Boolean(busy)} onAction={changeEdition} />
          </> : null}
        </section>

        <section className={CARD}>
          <h2 className="text-lg font-semibold">公式サイト</h2>
          {sources.length ? <ul className="divide-y divide-zinc-200">
            {sources.map((source) => <li key={source.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h3 className="font-semibold"><OfficialLink title={source.title} url={source.url} /></h3>
                  <p className="text-sm">{MODE_LABELS[source.mode] ?? source.mode}・{statusLabel(source.status)}</p>
                  {source.message ? <p className="text-sm text-amber-900">{source.message}</p> : null}
                  <p className="text-xs text-zinc-600">最終確認 {formatConfirmationDate(source.checkedAt)} ／ 最終取得成功 {formatConfirmationDate(source.lastSuccessAt)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {source.editionId ? <a href="#edition" className="inline-flex min-h-11 items-center px-3 text-sm underline"
                    onClick={() => openEdition(source.editionId ?? "", source.revisionId ?? "")}>大会版を確認</a> : null}
                  <button type="button" aria-label={`${source.title}を今すぐ再確認`} className={BUTTON} disabled={Boolean(busy)}
                    onClick={() => void doAction({ action: "check", sourceId: source.id }, source.id, "再確認が完了しました。")}>
                    {busy === source.id ? "確認中…" : "今すぐ再確認"}
                  </button>
                </div>
              </div>
              <ArchiveLinks artifacts={source.artifacts} />
            </li>)}
          </ul> : <p className="text-sm text-zinc-600">監視対象がありません。</p>}
        </section>
      </> : null}
    </div>
  );
}
