import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db/client";
import { publishedMeets } from "@/db/schema";
import { BadRequestError } from "@/lib/errors";
import {
  getStandardRevision,
  RevisionError,
  stageStandardRevision,
  type CandidateRow,
  type RevisionRow,
  type StageRevisionInput,
} from "@/lib/standard-revisions";
import { formatTimeMs } from "@/lib/time";

export function parseExpectedVersion(input: unknown): number {
  const parsed = z.number().int().nonnegative().safeParse(input);
  if (!parsed.success) {
    throw new BadRequestError("最新の公開版を読み込み直してから操作してください。");
  }
  return parsed.data;
}

export function expectedVersionFromQuery(request: Request): number {
  const value = new URL(request.url).searchParams.get("expectedVersion");
  return parseExpectedVersion(value !== null && /^\d+$/.test(value) ? Number(value) : null);
}

export function parseOfficialProofUrl(input: unknown): string | undefined {
  if (input === undefined || input === "") return undefined;
  const parsed = z.string().trim().max(3000).pipe(z.url({ protocol: /^https?$/ })).safeParse(input);
  if (!parsed.success) throw new BadRequestError("公式資料のURLにはHTTPまたはHTTPSを指定してください。");
  return parsed.data;
}

export function revisionApiError(error: unknown) {
  if (error instanceof RevisionError) {
    const status = error.code === "not_found" ? 404 : error.code === "invalid" ? 400 : 409;
    return NextResponse.json({ error: error.message }, { status });
  }
  if (error instanceof SyntaxError || error instanceof BadRequestError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  console.error(error);
  return NextResponse.json({ error: "Internal server error." }, { status: 500 });
}

export async function loadAdminMeet(meetId: string) {
  const [row] = await db.select().from(publishedMeets).where(eq(publishedMeets.id, meetId)).limit(1);
  if (!row) throw new RevisionError("not_found", "大会が見つかりません。");
  const revision = await getStandardRevision(row.editionId, row.revisionId);
  if (!revision) throw new RevisionError("not_found", "大会の公開版が見つかりません。");
  return { row, revision };
}

export function adminMeetResponse({ row }: Awaited<ReturnType<typeof loadAdminMeet>>) {
  return {
    id: row.id,
    level: row.level,
    district: row.district,
    venue: row.venue,
    season: row.season,
    course: row.course,
    name: row.name,
    meet_date: row.meetDate,
    meet_date_end: row.meetEndDate,
    metadata: row.metadataJson,
    updated_at: row.updatedAt.toISOString(),
    editionId: row.editionId,
    editionVersion: row.editionVersion,
  };
}

export function adminRecordResponse(row: RevisionRow) {
  return {
    id: row.id,
    gender: row.gender,
    age_min: row.ageMin,
    age_max: row.ageMax,
    grade_min: row.gradeMin,
    grade_max: row.gradeMax,
    region: row.region,
    event_code: row.eventCode,
    time: formatTimeMs(row.timeMs),
    time_ms: row.timeMs,
    source_id: row.sourceId,
    updated_at: row.updatedAt,
  };
}

export function stageAdminEdit(
  meet: Awaited<ReturnType<typeof loadAdminMeet>>,
  expectedVersion: number,
  reason: string,
  rows: CandidateRow[],
  options: { members?: StageRevisionInput["members"]; proofUrl?: string } = {},
) {
  if (meet.row.editionVersion !== expectedVersion) {
    throw new RevisionError("conflict", "大会版が更新されました。画面を再読込して差分を確認してください。");
  }
  if (meet.revision.status === "withdrawn") {
    throw new RevisionError("withdrawn", "この大会の版は取下げ済みです。原本から新しい取込候補を作成してください。");
  }
  return stageStandardRevision({
    editionId: meet.row.editionId, expectedVersion, origin: "manual", actor: "admin",
    reason, rows, members: options.members, evidence: options.proofUrl ? [{
      title: "公式資料（手動訂正）", url: options.proofUrl,
      kind: "manual_reference", recordedAt: new Date().toISOString(),
    }] : [],
  });
}
