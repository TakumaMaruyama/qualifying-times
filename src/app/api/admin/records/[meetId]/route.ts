import { type NextRequest, NextResponse } from "next/server";

import { isAdminRequest, isSameOriginAdminRequest } from "@/lib/admin-auth";
import { parseAdminMeetUpdateInput, parseAdminRecordUpsertInput, parseUuid } from "@/lib/admin-records-service";
import {
  adminMeetResponse, adminRecordResponse, expectedVersionFromQuery, loadAdminMeet,
  parseExpectedVersion, parseOfficialProofUrl, revisionApiError, stageAdminEdit,
} from "@/lib/admin-revision-service";
import { BadRequestError } from "@/lib/errors";

type RouteContext = { params: Promise<{ meetId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const meet = await loadAdminMeet(parseUuid((await context.params).meetId, "meetId"));
    const rows = meet.revision.rows.filter((row) => row.meetId === meet.row.id);
    rows.sort((a, b) => a.gender.localeCompare(b.gender) || a.ageMin - b.ageMin
      || a.ageMax - b.ageMax || a.eventCode.localeCompare(b.eventCode));
    return NextResponse.json({
      meet: adminMeetResponse(meet),
      records: rows.map(adminRecordResponse),
    });
  } catch (error) {
    return revisionApiError(error);
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const body = await request.json();
    const input = parseAdminRecordUpsertInput(body);
    const expectedVersion = parseExpectedVersion(body?.expectedVersion);
    const meet = await loadAdminMeet(parseUuid((await context.params).meetId, "meetId"));
    const newRow = {
      course: meet.row.course, gender: input.gender, ageMin: input.age_min,
      ageMax: input.age_max, eventCode: input.event_code, timeMs: input.time_ms,
    };
    const rows = meet.revision.rows.filter((row) =>
      !(row.course === newRow.course && row.gender === newRow.gender && row.ageMin === newRow.ageMin
        && row.ageMax === newRow.ageMax && row.eventCode === newRow.eventCode
        && row.region === null && row.gradeMin === null));
    const revision = await stageAdminEdit(meet, expectedVersion, "管理画面から標準記録の追加または訂正", [...rows, newRow], { proofUrl: parseOfficialProofUrl(body?.proofUrl) });
    return NextResponse.json({ editionId: revision.editionId, revisionId: revision.id }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const body = await request.json();
    const input = parseAdminMeetUpdateInput(body);
    const expectedVersion = parseExpectedVersion(body?.expectedVersion);
    const meet = await loadAdminMeet(parseUuid((await context.params).meetId, "meetId"));
    if (meet.row.season !== input.season || (input.level && meet.row.level !== input.level)
      || (input.meet_name && meet.row.name !== input.meet_name)) {
      throw new BadRequestError("大会名・年度・区分が異なる場合は、取込から別の大会版を作成してください。");
    }
    const revision = await stageAdminEdit(meet, expectedVersion, "管理画面から大会情報の訂正", meet.revision.rows, { proofUrl: parseOfficialProofUrl(body?.proofUrl), members: [{
      course: meet.row.course,
      meetDate: input.meet_date !== undefined ? input.meet_date : meet.row.meetDate,
      meetEndDate: input.meet_date_end !== undefined ? input.meet_date_end : meet.row.meetEndDate,
      metadata: input.metadata !== undefined ? input.metadata : meet.row.metadataJson as Record<string, unknown> | null,
    }] });
    return NextResponse.json({ editionId: revision.editionId, revisionId: revision.id }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const expectedVersion = expectedVersionFromQuery(request);
    const body = request.body ? await request.json() : null;
    const meet = await loadAdminMeet(parseUuid((await context.params).meetId, "meetId"));
    const rows = meet.revision.rows.filter((row) => row.meetId !== meet.row.id);
    const revision = await stageAdminEdit(meet, expectedVersion, "管理画面から対象水路の全標準記録の取下げ候補", rows, { proofUrl: parseOfficialProofUrl(body?.proofUrl) });
    return NextResponse.json({ editionId: revision.editionId, revisionId: revision.id }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}
