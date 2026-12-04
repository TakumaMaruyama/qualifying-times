import { and, asc, count, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/db/client";
import { publishedMeets, publishedStandards } from "@/db/schema";
import { isAdminRequest } from "@/lib/admin-auth";
import { parseAdminRecordsFilter } from "@/lib/admin-records-service";
import { revisionApiError } from "@/lib/admin-revision-service";

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const filter = parseAdminRecordsFilter({
      level: request.nextUrl.searchParams.get("level"),
      season: request.nextUrl.searchParams.get("season"),
      course: request.nextUrl.searchParams.get("course"),
    });
    const m = publishedMeets;
    const s = publishedStandards;
    const rows = await db.select({
      id: m.id, name: m.name, district: m.district, venue: m.venue, season: m.season, course: m.course,
      meetDate: m.meetDate, meetDateEnd: m.meetEndDate, metadata: m.metadataJson,
      updatedAt: m.updatedAt, editionVersion: m.editionVersion, rowCount: count(s.id),
    }).from(m).leftJoin(s, and(eq(s.meetId, m.id), eq(s.revisionId, m.revisionId)))
      .where(and(
        eq(m.level, filter.level),
        filter.season === null ? undefined : eq(m.season, filter.season),
        filter.course === null || filter.course === "ANY" ? undefined : eq(m.course, filter.course),
      ))
      .groupBy(m.id, m.name, m.district, m.venue, m.season, m.course, m.meetDate, m.meetEndDate,
        m.metadataJson, m.updatedAt, m.editionVersion)
      .orderBy(asc(m.meetDate), asc(m.meetEndDate), asc(m.season), asc(m.name), asc(m.course));

    return NextResponse.json({
      meets: rows.map((row) => ({
        id: row.id, name: row.name, district: row.district, venue: row.venue, season: row.season, course: row.course,
        meet_date: row.meetDate, meet_date_end: row.meetDateEnd, metadata: row.metadata,
        updated_at: row.updatedAt.toISOString(), row_count: row.rowCount, editionVersion: row.editionVersion,
      })),
    });
  } catch (error) {
    return revisionApiError(error);
  }
}
