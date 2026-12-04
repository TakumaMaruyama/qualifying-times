import { type NextRequest, NextResponse } from "next/server";
import { isAdminRequest, isSameOriginAdminRequest } from "@/lib/admin-auth";
import { acknowledgeMonitorAlert } from "@/lib/monitor-service";

export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ alertId: string }> }) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  const { alertId } = await context.params;
  try {
    if (!await acknowledgeMonitorAlert(alertId, "admin")) return NextResponse.json({ error: "通知が見つかりません。" }, { status: 404 });
    return NextResponse.json({ acknowledged: true });
  } catch {
    return NextResponse.json({ error: "通知を確認済みにできませんでした。" }, { status: 500 });
  }
}
