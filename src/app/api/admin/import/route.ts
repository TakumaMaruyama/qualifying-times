import { createHash, randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";

import { isAdminRequest, isSameOriginAdminRequest } from "@/lib/admin-auth";
import { parseExpectedVersion, revisionApiError } from "@/lib/admin-revision-service";
import { prepareImport, validateAdminImportRequest } from "@/lib/import-service";
import { RevisionError, stageStandardRevision } from "@/lib/standard-revisions";

export async function POST(request: NextRequest) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isSameOriginAdminRequest(request)) return NextResponse.json({ error: "管理画面から操作してください。" }, { status: 403 });
  try {
    const body = await request.json();
    const input = validateAdminImportRequest(body);
    const expectedVersion = parseExpectedVersion(body?.expectedVersion);
    const prepared = await prepareImport(input);
    const { preview } = prepared;
    if (body?.expectedEditionId !== preview.meet.editionId || expectedVersion !== preview.meet.editionVersion) {
      throw new RevisionError("conflict", "大会版が変更されました。プレビューをやり直してください。");
    }
    if (preview.errors.length > 0) {
      return NextResponse.json({ error: "取込行の誤りを修正してください。", errors: preview.errors, counts: preview.counts }, { status: 400 });
    }
    const imported = Buffer.from(input.jsonText, "utf8");
    const original = input.original && Buffer.from(input.original.bodyBase64, "base64");
    const recordedAt = new Date().toISOString();
    const sourceId = randomUUID();
    const evidence = input.original && original ? [{
      ...preview.source, id: sourceId, mediaType: input.original.mediaType,
      recordedAt, bodyBase64: input.original.bodyBase64, sha256: createHash("sha256").update(original).digest("hex"),
      verification: { kind: "manual_original", fileName: input.original.title },
    }, {
      title: "取込用 JSON", url: null, pages: null, mediaType: "application/json",
      recordedAt, bodyBase64: imported.toString("base64"), sha256: createHash("sha256").update(imported).digest("hex"),
      verification: { kind: "manual_transcription" },
    }] : [{ ...preview.source, id: sourceId, recordedAt }, {
      title: `取込用 JSON（${preview.source.title}）`, url: null, pages: null,
      recordedAt, sha256: createHash("sha256").update(imported).digest("hex"),
      bodyBase64: imported.toString("base64"), mediaType: "application/json",
      verification: { kind: "manual_transcription" },
    }];
    const revision = await stageStandardRevision({
      ...(prepared.edition ? { editionId: prepared.edition.id } : { edition: prepared.identity }),
      expectedVersion, origin: "manual", actor: "admin", reason: "管理画面から対象水路の公式標準記録を取込",
      effectiveOn: input.effectiveOn,
      rows: prepared.rows.map((row) => row.course === input.course ? { ...row, sourceId } : row),
      members: [prepared.member],
      evidence,
    });

    return NextResponse.json({
      meetId: revision.members.find((member) => member.course === input.course)?.id ?? null,
      editionId: revision.editionId, revisionId: revision.id,
      counts: preview.counts, errors: preview.errors,
    }, { status: 201 });
  } catch (error) {
    return revisionApiError(error);
  }
}
