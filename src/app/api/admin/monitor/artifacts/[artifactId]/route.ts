import { type NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";
import { getMonitorArtifact } from "@/lib/monitor-service";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ artifactId: string }> }) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const { artifactId } = await context.params;
  try {
    const artifact = await getMonitorArtifact(artifactId);
    if (!artifact) return NextResponse.json({ error: "原本が見つかりません。" }, { status: 404 });
    const extension = artifact.mediaType === "application/pdf" ? "pdf" : "bin";
    return new Response(new Uint8Array(artifact.body), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="official-${artifact.sha256}.${extension}"`,
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "原本を取得できませんでした。" }, { status: 500 });
  }
}
