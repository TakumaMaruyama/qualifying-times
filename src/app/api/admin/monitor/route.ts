import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { pool } from "@/db/client";
import { isAdminRequest, isSameOriginAdminRequest } from "@/lib/admin-auth";
import { enqueueMonitorCheck, getMonitorAdminStatus } from "@/lib/monitor-service";
import { isMonitorNotificationConfigured, sendMonitorNotifications } from "@/lib/monitor-notifications.mjs";
import {
  compareStandardRows,
  getRevisionState,
  getStandardRevision,
  holdStandardEdition,
  listStandardEditions,
  listStandardRevisions,
  publishStandardRevision,
  RevisionError,
  rollbackStandardRevision,
  withdrawStandardRevision,
  type RevisionDiff,
  type RevisionEvidence,
  type RevisionScope,
  type StandardRevision,
} from "@/lib/standard-revisions";
import { safeSourceUrl } from "@/lib/standard-presentation";
import { getWeeklyMonitorHealth } from "@/lib/weekly-health";

export const runtime = "nodejs";

const lookupSchema = z.object({
  editionId: z.uuid().optional(),
  revisionId: z.uuid().optional(),
});
const changeSchema = z.object({
  editionId: z.uuid(),
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(1000),
});
const revisionAction = changeSchema.extend({ revisionId: z.uuid() });
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check"), sourceId: z.string().trim().min(1).max(128) }),
  z.object({ action: z.literal("retry_notifications") }),
  changeSchema.extend({
    action: z.literal("hold"), held: z.boolean(),
    revisionId: z.uuid().optional(),
    rowIds: z.array(z.uuid()).min(1).max(10000).optional(),
    confirmed: z.literal(true).optional(),
  }),
  revisionAction.extend({ action: z.literal("publish"), confirmed: z.literal(true) }),
  revisionAction.extend({ action: z.literal("rollback"), confirmed: z.literal(true) }),
  revisionAction.extend({ action: z.literal("withdraw") }),
]);

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function handleError(error: unknown) {
  if (error instanceof RevisionError) {
    const status = error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409;
    return json({ error: error.message }, status);
  }
  console.error("Admin monitoring request failed", error);
  return json({ error: "監視の操作に失敗しました。現在の状態を再読込してから、もう一度お試しください。" }, 500);
}

function officialEvidence(source: RevisionEvidence) {
  return Boolean(safeSourceUrl(source.url)
    || (source.bodyBase64 && source.kind !== "manual_transcription" && source.verification?.kind !== "manual_transcription"));
}

function displayRevision(revision: StandardRevision, diff: RevisionDiff) {
  return {
    id: revision.id,
    createdAt: revision.createdAt,
    effectiveOn: revision.effectiveOn,
    origin: revision.origin,
    reason: revision.reason,
    status: revision.status,
    rowCount: revision.rows.length,
    diff,
    evidence: revision.evidence.map((source) => ({
      id: source.id, title: source.title, url: source.url, pages: source.pages,
      sha256: source.sha256, observedAt: source.observedAt,
      recordedAt: source.recordedAt, confirmedOn: source.confirmedOn, verifiedAt: source.verifiedAt,
      saved: Boolean(source.bodyBase64), verified: source.verification?.passed === true,
      official: officialEvidence(source), inherited: source.inherited === true,
    })),
  };
}

function compareVersions(current: StandardRevision | null, revision: StandardRevision) {
  return compareStandardRows(current?.rows ?? [], revision.rows, current?.members ?? [], revision.members);
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) return json({ error: "管理者としてログインしてください。" }, 401);

  const parsed = lookupSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return json({ error: "大会版の指定が正しくありません。" }, 400);
  const { editionId, revisionId } = parsed.data;

  try {
    if (!editionId) {
      const [monitor, editions, health] = await Promise.all([getMonitorAdminStatus(), listStandardEditions(), getWeeklyMonitorHealth()]);
      return json({ ...monitor, editions, health, notificationConfigured: isMonitorNotificationConfigured() });
    }
    const [edition, revisions] = await Promise.all([getRevisionState(editionId), listStandardRevisions(editionId)]);
    if (!edition) return json({ error: "大会版が見つかりません。" }, 404);
    const chosenId = revisionId ?? revisions.find(({ status }) => status === "candidate")?.id
      ?? edition.activeRevisionId ?? revisions[0]?.id;
    if (!chosenId) return json({ edition, revisions, revision: null, holdRows: [] });

    const [chosen, current] = await Promise.all([
      getStandardRevision(editionId, chosenId),
      edition.activeRevisionId && edition.activeRevisionId !== chosenId
        ? getStandardRevision(editionId, edition.activeRevisionId) : null,
    ]);
    if (!chosen) return json({ error: "変更版が見つかりません。" }, 404);
    const diff = chosenId === edition.activeRevisionId
      ? chosen.diff : compareVersions(current, chosen);
    const active = chosenId === edition.activeRevisionId ? chosen : current;
    const holdRows = active?.rows.map((row) => ({ id: row.id, ...rowScope(row) })) ?? [];
    return json({ edition, revisions, holdRows, revision: displayRevision(chosen, diff) });
  } catch (error) {
    return handleError(error);
  }
}

function rowScope(row: RevisionScope): RevisionScope {
  return {
    course: row.course, region: row.region, gender: row.gender,
    ageMin: row.ageMin, ageMax: row.ageMax, gradeMin: row.gradeMin, gradeMax: row.gradeMax, eventCode: row.eventCode,
  };
}

function changedScopes(diff: RevisionDiff, revisions: StandardRevision[]): RevisionScope[] {
  const changedTerms = new Set(diff.termsChanged?.filter(({ before, after }) => JSON.stringify(before) !== JSON.stringify(after))
    .map(({ course }) => course));
  const termsRows = revisions.flatMap(({ rows }) => rows.filter(({ course }) => changedTerms.has(course)));
  const classRows = diff.termsChanged?.flatMap(({ course, officialClasses }) => {
    if (!officialClasses) return [];
    const previous = new Set(officialClasses.before.map((entry) => JSON.stringify(entry)));
    const current = new Set(officialClasses.after.map((entry) => JSON.stringify(entry)));
    return [...officialClasses.before.filter((entry) => !current.has(JSON.stringify(entry))),
      ...officialClasses.after.filter((entry) => !previous.has(JSON.stringify(entry)))].map((entry) => ({ ...entry, course }));
  }) ?? [];
  const scopes = [...diff.added, ...diff.removed, ...diff.changed.map(({ before }) => before), ...termsRows, ...classRows].map(rowScope);
  return [...new Map(scopes.map((scope) => [JSON.stringify(scope), scope])).values()];
}

export async function POST(request: NextRequest) {
  if (!isAdminRequest(request)) return json({ error: "管理者としてログインしてください。" }, 401);
  if (!isSameOriginAdminRequest(request)) return json({ error: "管理画面から操作してください。" }, 403);
  const actor = "admin";

  try {
    const parsed = inputSchema.safeParse(await request.json());
    if (!parsed.success) return json({ error: "操作内容と理由を確認してください。" }, 400);
    const input = parsed.data;
    switch (input.action) {
      case "retry_notifications":
        return json(await sendMonitorNotifications(pool));
      case "check": {
        const result = await enqueueMonitorCheck(input.sourceId, actor);
        return result ? json(result) : json({ error: "監視対象が見つかりません。" }, 404);
      }
      case "publish": {
        const draft = await getStandardRevision(input.editionId, input.revisionId);
        if (!draft) return json({ error: "変更版が見つかりません。" }, 404);
        const hasChanges = draft.diff.added.length || draft.diff.changed.length || draft.diff.removed.length || draft.diff.termsChanged?.length;
        if ((!draft.rows.length && !draft.diff.removed.length)
          || !draft.evidence.some((source) => officialEvidence(source) && (!hasChanges || source.inherited !== true))) {
          return json({ error: "数値と公式原本を確認できる候補を作成してください。" }, 409);
        }
        return json(await publishStandardRevision({ ...input, actor, mode: "manual", attested: true }));
      }
      case "rollback":
        return json(await rollbackStandardRevision({ ...input, actor }));
      case "withdraw":
        return json(await withdrawStandardRevision({ ...input, actor }));
      case "hold": {
        if (!input.held && !input.confirmed) return json({ error: "公式原本との確認が必要です。" }, 400);
        let holdScopes = null;
        if (input.held && (input.revisionId || input.rowIds)) {
          if (input.revisionId && input.rowIds) return json({ error: "対象行か差分を選択してください。" }, 400);
          const edition = await getRevisionState(input.editionId);
          if (!edition) return json({ error: "対象の大会版が見つかりません。" }, 404);
          if (edition.version !== input.expectedVersion) return json({ error: "大会版が更新されました。現在の状態を再読込してください。" }, 409);
          if (edition.held && !edition.holdScopes) return json({ error: "大会版全体が保留されています。" }, 409);
          const current = edition.activeRevisionId
            ? await getStandardRevision(input.editionId, edition.activeRevisionId) : null;
          if (input.rowIds) {
            const ids = new Set(input.rowIds);
            const rows = current?.rows.filter(({ id }) => ids.has(id)) ?? [];
            if (rows.length !== ids.size) return json({ error: "公開中の対象行を選び直してください。" }, 409);
            holdScopes = rows.map(rowScope);
          } else if (input.revisionId) {
            const candidate = await getStandardRevision(input.editionId, input.revisionId);
            if (!candidate) return json({ error: "対象の変更版が見つかりません。" }, 404);
            const diff = candidate.id === current?.id ? candidate.diff : compareVersions(current, candidate);
            holdScopes = changedScopes(diff, current ? [current, candidate] : [candidate]);
          }
          if (!holdScopes?.length) return json({ error: "保留できる記録がありません。" }, 409);
          holdScopes = [...new Map([...(edition.holdScopes ?? []), ...holdScopes]
            .map((scope) => [JSON.stringify(scope), scope])).values()];
        }
        return json(await holdStandardEdition({ ...input, actor, holdScopes }));
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: "操作を読み込めませんでした。" }, 400);
    return handleError(error);
  }
}
