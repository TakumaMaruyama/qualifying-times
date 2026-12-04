import { and, eq, sql } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/db/client";
import { cheerClicks } from "@/db/schema";
import {
  getCheerRefreshDelay,
  getCheerUserId,
  getTodayIsoInCheerTimeZone,
  hashCheerUserId,
  setCheerUserCookie,
} from "@/lib/cheer";

export const dynamic = "force-dynamic";

type CheerStatusResponse = {
  totalCount: number;
  hasIdentity: boolean;
  canCheer: boolean;
  today: string;
  refreshAfterMs: number;
};

type CheerPostResponse = CheerStatusResponse & {
  accepted: boolean;
};

function toNonNegativeCount(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? "0"), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}

async function getTotalCheerCount(): Promise<number> {
  const rows = await db
    .select({
      count: sql<number>`count(*)::int`,
    })
    .from(cheerClicks);

  return toNonNegativeCount(rows[0]?.count);
}

async function hasCheeredOnDate(userHash: string, cheerDate: string): Promise<boolean> {
  const rows = await db
    .select({ id: cheerClicks.id })
    .from(cheerClicks)
    .where(and(eq(cheerClicks.userHash, userHash), eq(cheerClicks.cheerDate, cheerDate)))
    .limit(1);

  return rows.length > 0;
}

function buildJsonResponse<T extends Record<string, unknown>>(body: T, status = 200): NextResponse {
  const response = NextResponse.json(body, { status });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: NextRequest) {
  const userId = getCheerUserId(request);
  const today = getTodayIsoInCheerTimeZone();

  try {
    const [totalCount, alreadyCheeredToday] = await Promise.all([
      getTotalCheerCount(),
      userId ? hasCheeredOnDate(hashCheerUserId(userId), today) : false,
    ]);

    return buildJsonResponse<CheerStatusResponse>({
      totalCount,
      hasIdentity: Boolean(userId),
      canCheer: Boolean(userId) && !alreadyCheeredToday,
      today,
      refreshAfterMs: getCheerRefreshDelay(today),
    });
  } catch (error) {
    console.error(error);
    return buildJsonResponse({ error: "Internal server error." }, 500);
  }
}

// The browser serializes this request across tabs, then checks that the cookie was returned.
export function PUT(request: NextRequest) {
  const response = new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (!getCheerUserId(request)) setCheerUserCookie(response, request);
  return response;
}

export async function POST(request: NextRequest) {
  const userId = getCheerUserId(request);
  if (!userId) return buildJsonResponse({ error: "Cookieを許可して、ページを再読み込みしてください。" }, 409);
  const userHash = hashCheerUserId(userId);
  const today = getTodayIsoInCheerTimeZone();

  try {
    const inserted = await db
      .insert(cheerClicks)
      .values({
        userHash,
        cheerDate: today,
      })
      .onConflictDoNothing({
        target: [cheerClicks.userHash, cheerClicks.cheerDate],
      })
      .returning({ id: cheerClicks.id });

    const totalCount = await getTotalCheerCount();

    return buildJsonResponse<CheerPostResponse>({
      accepted: inserted.length > 0,
      totalCount,
      hasIdentity: true,
      canCheer: false,
      today,
      refreshAfterMs: getCheerRefreshDelay(today),
    });

  } catch (error) {
    console.error(error);
    return buildJsonResponse({ error: "Internal server error." }, 500);
  }
}
