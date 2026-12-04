import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { isAdminRequest } from "@/lib/admin-auth";
import { getStandardRevision } from "@/lib/standard-revisions";

export const runtime = "nodejs";

const querySchema = z.object({ editionId: z.uuid(), revisionId: z.uuid(), evidenceId: z.uuid() });

function download(body: Buffer, mediaType?: string) {
  const extension = mediaType === "application/pdf" ? "pdf"
    : mediaType === "text/html" ? "html"
    : mediaType === "text/csv" ? "csv"
    : mediaType === "application/json" ? "json" : "bin";
  return new NextResponse(new Uint8Array(body), { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="official-source.${extension}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) return new NextResponse(null, { status: 401 });
  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return new NextResponse(null, { status: 400 });
  const query = parsed.data;

  try {
    const revision = await getStandardRevision(query.editionId, query.revisionId);
    const evidence = revision?.evidence.find(({ id }) => id === query.evidenceId);
    return evidence?.bodyBase64
      ? download(Buffer.from(evidence.bodyBase64, "base64"), evidence.mediaType)
      : new NextResponse(null, { status: 404 });
  } catch (error) {
    console.error("Admin evidence download failed", error);
    return new NextResponse(null, { status: 500 });
  }
}
