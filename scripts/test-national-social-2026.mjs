import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { createExpansionDatabase, expansionApplySql, expansionVerifySql, prepareExpansionSnapshot, readExpansionCatalogs } from "./prepare-standards-expansion.mjs";

const archive = process.argv[2] ?? ".local/standards-source-archive";
const catalogPath = fileURLToPath(new URL("../data/expansion/national-social-2026.json", import.meta.url));
const [{ parts, identity } = {}] = readExpansionCatalogs([catalogPath], { originalDirectory: archive, referenceOnly: true });
assert.equal(parts.length, 1);
const [{ member, rows, evidence }] = parts;
const terms = member.metadata.standardTerms;
assert.deepEqual([identity.level, identity.season, identity.round, member.course, member.meetDate, member.meetEndDate],
  ["national", 2026, "第9回", "ANY", "2026-10-31", "2026-11-01"]);
assert.deepEqual([terms.bothCourses, terms.tie, terms.requiresEligibilityCheck], [true, "allowed", true]);
assert.match(terms.eligibility, /^日本水泳連盟の競技者登録区分「5：一般」が対象です。.+女子800m自由形・男子1500m自由形は、同じ性別の400m自由形/);
assert.match(terms.eligibility, /18歳未満の参加者は親権者同意書が必要/);
assert.ok(rows.every((row) => row.ageMin === 0 && row.ageMax === 120 && row.gradeMin === null && row.gradeMax === null));
assert.deepEqual(evidence.pages, [1, 2, 3]);

function readHtml(hash) {
  const body = readFileSync(resolve(archive, `${hash}.html`));
  assert.equal(createHash("sha256").update(body).digest("hex"), hash);
  return body.toString("utf8");
}

function elements(node, match) {
  return (node.childNodes ?? []).flatMap((child) => [...(match(child) ? [child] : []), ...elements(child, match)]);
}

function content(node) {
  return node.value ?? (node.childNodes ?? []).map(content).join("").trim();
}

const notice = readHtml("820bee9d63c6b0c208c94fcf2f6c53ac7f13e407c5fae969fa4f75c148f03933");
assert.match(notice, /2026\.9\.18[^\n]+男子400ｍ個人メドレー[^\n]+4'45\.15⇒正：4'46\.15/);
const html = parse(readHtml("98407c25cb3392734a9ec1703fe11b7e9e3b9f8c8c69a5df1e3efdfac5a3a8be"));
const eventCodes = new Map([["自由形", "FR"], ["背泳ぎ", "BK"], ["平泳ぎ", "BR"], ["バタフライ", "FL"],
  ["個人メドレー", "IM"], ["フリーリレー", "FRR"], ["メドレーリレー", "MRR"]]);
const tables = elements(html, (node) => node.tagName === "table" && node.attrs.some(({ name, value }) => name === "class" && value === "record-table"));
assert.equal(tables.length, eventCodes.size);
const htmlTimes = tables.flatMap((table) => {
  const [heading] = elements(table.parentNode, (node) => node.tagName === "h3");
  const code = eventCodes.get(content(heading).normalize("NFKC").replaceAll("－", "ー").replaceAll("-", "ー"));
  assert.ok(code);
  const [body] = elements(table, (node) => node.tagName === "tbody");
  return elements(body, (node) => node.tagName === "tr").flatMap((row) => {
    const [distance, men, women] = elements(row, (node) => node.tagName === "th" || node.tagName === "td").map(content);
    return [["M", men], ["F", women]].filter(([, time]) => time !== "-----").map(([gender, time]) => {
      const [seconds, fraction] = time.split(".");
      const value = seconds.split(":").map(Number).reduce((total, term) => total * 60 + term, 0) * 1000 + Number(fraction) * 10;
      return `${gender}/${code}_${parseInt(distance, 10)}/${value}`;
    });
  });
}).sort();
assert.equal(htmlTimes.length, 32);
assert.equal(new Set(htmlTimes).size, 32);
assert.deepEqual(htmlTimes, rows.map(({ gender, eventCode, timeMs }) => `${gender}/${eventCode}/${timeMs}`).sort());
assert.ok(htmlTimes.includes("M/IM_400/286150"));

const [group] = readExpansionCatalogs([catalogPath], { originalDirectory: archive, referenceOnly: true });
const snapshot = await prepareExpansionSnapshot([group]);
const db = await createExpansionDatabase();
try {
  const status = async () => (await db.query(expansionVerifySql(snapshot))).rows[0];
  const unrelatedSnapshot = await prepareExpansionSnapshot([{ ...group, identity: { ...identity, name: "独立した既存版" } }]);
  await db.exec(expansionApplySql(unrelatedSnapshot));
  const unrelatedId = unrelatedSnapshot.standard_editions[0].id;
  const other = async () => (await db.query(`SELECT to_jsonb(e) AS edition, to_jsonb(r) AS revision, to_jsonb(a) AS action
    FROM standard_editions e JOIN standard_revisions r ON r.id=e.active_revision_id
    JOIN standard_revision_actions a ON a.edition_id=e.id WHERE e.id=$1`, [unrelatedId])).rows;
  const original = await other();
  assert.equal((await status()).status, "ready");
  await db.query(`INSERT INTO standard_editions (level,season,name,identity_key) VALUES ('national',2026,$1,'collision fixture')`, [identity.name]);
  assert.equal((await status()).status, "collision");
  await assert.rejects(() => db.exec(expansionApplySql(snapshot)), /Existing standards edition conflicts/);
  await db.exec(`DELETE FROM standard_editions WHERE identity_key='collision fixture'`);
  await db.exec(expansionApplySql(snapshot));
  const applied = await status();
  assert.equal(applied.status, "verified");
  assert.equal(Number(applied.row_count), 32);
  await db.exec(expansionApplySql(snapshot));
  assert.deepEqual(await status(), applied);
  assert.deepEqual(await other(), original);
  console.log("Social championship: PDF archive, all 32 HTML/PDF times, correction notice, eligibility, collision guard and isolated expansion verified.");
} finally {
  await db.close();
}
