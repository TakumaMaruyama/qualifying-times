import { type NextRequest, NextResponse } from "next/server";

import { isAdminRequest, isSameOriginAdminRequest } from "@/lib/admin-auth";
import { parseAdminRecordUpsertInput, parseUuid } from "@/lib/admin-records-service";
import {
  expectedVersionFromQuery, loadAdminMeet, parseExpectedVersion, parseOfficialProofUrl, revisionApiError, stageAdminEdit,
} from "@/lib/admin-revision-service";
import { RevisionError } from "@/lib/standard-revisions";

type RouteContext = { params: Promise<{ meetId: string; recordId: string }> };

export async function PATCH(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const params = await context.params;
    const meet = await loadAdminMeet(parseUuid(params.meetId, "meetId"));
    const recordId = parseUuid(params.recordId, "recordId");
    const record = meet.revision.rows.find((row) => row.meetId === meet.row.id && row.id === recordId);
    if (!record) throw new RevisionError("not_found", "標準記録が見つかりません。");

    const body = await request.json();
    const input = parseAdminRecordUpsertInput(body);
    const expectedVersion = parseExpectedVersion(body?.expectedVersion);
    const rows = meet.revision.rows.map((row) => row.id !== record.id ? row : {
      ...row, gender: input.gender, ageMin: input.age_min, ageMax: input.age_max,
      eventCode: input.event_code, timeMs: input.time_ms,
      sourceId: body?.proofUrl ? undefined : row.sourceId,
    });
    const revision = await stageAdminEdit(meet, expectedVersion, "管理画面から標準記録の訂正", rows, { proofUrl: parseOfficialProofUrl(body?.proofUrl) });
    return NextResponse.json({ editionId: revision.editionId, revisionId: revision.id }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const params = await context.params;
    const expectedVersion = expectedVersionFromQuery(request);
    const body = request.body ? await request.json() : null;
    const meet = await loadAdminMeet(parseUuid(params.meetId, "meetId"));
    const recordId = parseUuid(params.recordId, "recordId");
    if (!meet.revision.rows.some((row) => row.meetId === meet.row.id && row.id === recordId)) {
      throw new RevisionError("not_found", "標準記録が見つかりません。");
    }
    const rows = meet.revision.rows.filter((row) => row.id !== recordId);
    const revision = await stageAdminEdit(meet, expectedVersion, "管理画面から標準記録の削除候補", rows, { proofUrl: parseOfficialProofUrl(body?.proofUrl) });
    return NextResponse.json({ editionId: revision.editionId, revisionId: revision.id }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}
