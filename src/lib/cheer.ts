import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

import { getCurrentDatePartsInTimeZone, toIsoDateString } from "@/lib/date";

export const CHEER_COOKIE_NAME = "cheer_user_id";
export const CHEER_TIME_ZONE = "Asia/Tokyo";

const CHEER_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;
const CHEER_DAY_MS = 24 * 60 * 60 * 1000;

export function getCheerUserId(request: NextRequest): string | undefined {
  return request.cookies.get(CHEER_COOKIE_NAME)?.value.trim() || undefined;
}

export function hashCheerUserId(userId: string): string {
  return crypto.createHash("sha256").update(userId).digest("hex");
}

export function getTodayIsoInCheerTimeZone(): string {
  const parts = getCurrentDatePartsInTimeZone(CHEER_TIME_ZONE);
  return toIsoDateString(parts);
}

export function getCheerRefreshDelay(today: string): number {
  // Midnight JST is UTC+09:00. If the response crossed midnight, retry soon.
  const nextMidnight = Date.parse(`${today}T00:00:00+09:00`) + CHEER_DAY_MS;
  return Math.max(1000, nextMidnight - Date.now());
}

function isSecureRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.toLowerCase().includes("https");
  }
  return request.nextUrl.protocol === "https:";
}

export function setCheerUserCookie(
  response: NextResponse,
  request: NextRequest,
): void {
  response.cookies.set({
    name: CHEER_COOKIE_NAME,
    value: crypto.randomUUID(),
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: CHEER_COOKIE_MAX_AGE_SECONDS,
  });
}
