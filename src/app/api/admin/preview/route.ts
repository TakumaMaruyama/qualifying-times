import { type NextRequest, NextResponse } from "next/server";

import { isAdminRequest } from "@/lib/admin-auth";
import { revisionApiError } from "@/lib/admin-revision-service";
import { buildImportPreview, validateAdminImportRequest } from "@/lib/import-service";

export async function POST(request: NextRequest) {
  try {
    if (!isAdminRequest(request)) {
      return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
    }

    const body = await request.json();
    const input = validateAdminImportRequest(body);
    const preview = await buildImportPreview(input);

    return NextResponse.json(preview);
  } catch (error) {
    return revisionApiError(error);
  }
}
