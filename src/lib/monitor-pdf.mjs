import { execFile } from "node:child_process";
import { resolve } from "node:path";

// The digest covers the approved participation conditions and edition identity, excluding the times table.
const approvedConditions = "2cdbd24463be011e0ffb341995eb6beafe0c11d0a5395fb86db53925f5c83004";
const rowKey = ({ eventCode, course, gender, ageMin, ageMax }) => [eventCode, course, gender, ageMin, ageMax].join(":");

export async function verifyJapanOpenPdf(body, htmlRows) {
  if (!body) return { code: "paper_unavailable" };
  const result = await new Promise((done) => {
    const child = execFile("python3", [resolve(process.cwd(), "scripts/monitor-japan-open-pdf.py")], {
      timeout: 6000, killSignal: "SIGKILL", maxBuffer: 64 * 1024,
      env: { PATH: process.env.PATH, LANG: "C.UTF-8", PYTHONPATH: process.env.STANDARDS_MONITOR_PYTHONPATH },
    }, (error, stdout) => {
      if (error) return done({ code: "paper_unavailable" });
      try { return done(JSON.parse(stdout)); } catch { return done({ code: "paper_disagrees" }); }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(body);
  });
  if (result.code) return { code: result.code };
  if (result.conditions !== approvedConditions || result.rows.length !== htmlRows.length) return { code: "paper_disagrees" };
  const paper = new Map(result.rows.map((row) => [rowKey(row), row.timeMs]));
  const differences = htmlRows.filter((row) => paper.get(rowKey(row)) !== row.timeMs);
  return differences.length ? { code: "paper_disagrees", scopes: differences } : {};
}
