import { createHash } from "node:crypto";
import { parse } from "parse5";

export const digest = (value) => createHash("sha256").update(value).digest("hex");
const normalized = (value) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
const attrs = (node, name) => node.attrs?.find((attr) => attr.name === name)?.value;
const descendants = (node, predicate) => (node.childNodes ?? []).flatMap((child) => [
  ...(predicate(child) ? [child] : []),
  ...descendants(child, predicate),
]);
const nodeText = (node) => {
  if (node.nodeName === "#text") return node.value;
  if (["script", "style", "template", "#comment"].includes(node.nodeName)) return "";
  if (node.tagName === "br") return " ";
  return (node.childNodes ?? []).map(nodeText).join("");
};
const tag = (name) => (node) => node.tagName === name;
const hasClass = (goal) => (node) => attrs(node, "class")?.split(/\s+/).includes(goal);
const text = (node) => normalized(nodeText(node));
const allowedDocLabel = /標準記録|資格級|採用基準|派遣基準|大会(?:実施)?要[項綱]|開催要項|^要[項綱]$/;
const excludedDocLabel = /大会結果|競技結果|速報|ランキング|エントリー|同意書|参加選手|名簿|タイムテーブル/;
const changeNote = /訂正|差し替|差替|改訂|修正|変更|撤回|取消|未定|近日|追って|後日|予定/;
const standardsContext = /標準記録|派遣(?:標準|基準)/;
const eligibilityPatterns = [
  /資格級|(?:参加|出場)(?:資格|条件|対象|年齢|区分)/,
  /(?:高校生|中学生|小学生|大学生|(?:小学|中学|高校)\d年生|\d{1,2}歳)(?:以下|以上|未満|のみ|限定|に限|対象)/,
  /(?:県[内外]|都[内外]|道[内外]|府[内外]|地区)(?:選手)?登録(?:者|選手)/,
  /(?:短水路|長水路)のみ|同(?:記録|タイム)(?:可|不可)|記録の有効期間|適用(?:日|期間|開始)|(?:から|以降|まで)適用/,
];
const mentionsEligibility = (value) => eligibilityPatterns.some((pattern) => pattern.test(value));

export class MonitorBlock extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function htmlSummary(html, baseUrl, keyword, trackProfile = false) {
  const doc = parse(html);
  const qualification = keyword === "資格級"
    ? descendants(doc, (node) => attrs(node, "id") === "qualification")[0]
    : null;
  const area = qualification ?? descendants(doc, hasClass("article-main"))[0]
    ?? descendants(doc, tag("article"))[0]
    ?? descendants(doc, tag("main"))[0]
    ?? descendants(doc, (node) => attrs(node, "id") === "main-content")[0]
    ?? descendants(doc, tag("body"))[0];
  const context = trackProfile ? descendants(doc, tag("main"))[0] ?? area : area;
  const title = descendants(doc, tag("title")).map(text).join(" ");
  const sections = descendants(context, (node) => /^(h[1-5]|p|li|tr|strong|aside|a)$/.test(node.tagName ?? "")
    || (node.tagName === "div" && (hasClass("note")(node) || hasClass("notice")(node))));
  const subject = normalized(keyword ?? "");
  const matches = (value) => !subject || value.includes(subject);
  const notes = [...new Set(sections.flatMap((node) => {
    const value = text(node);
    if (value.length > 750 || (!standardsContext.test(value) && !mentionsEligibility(value)) || excludedDocLabel.test(value)) return [];
    if (matches(value) || matches(title)) return [value];
    const siblings = (node.parentNode?.childNodes ?? []).filter((sibling) => sibling.tagName);
    const at = siblings.indexOf(node);
    return at >= 0 && siblings.slice(Math.max(0, at - 2), at + 3).some((sibling) => text(sibling).length <= 350 && matches(text(sibling)))
      ? [value] : [];
  }))].sort();
  const notices = notes.filter((value) => changeNote.test(value));
  const corrections = notices.filter((value) =>
    /訂正|差し替|差替|改訂|修正|変更|撤回|取消/.test(value) && !/未定|近日|追って|後日|予定|次年度|翌年度/.test(value));
  const applicableTerms = notes.filter((value) => (mentionsEligibility(value) || /標準記録は/.test(value))
    && !/次年度|翌年度|近日|追って|後日|未定/.test(value));
  const qualificationTable = descendants(area, tag("h2")).some((node) => text(node).startsWith("資格級"));
  const standardTables = descendants(area, (node) => node.tagName === "table" && (qualificationTable || hasClass("record-table")(node)
    || descendants(node, tag("caption")).some((caption) => standardsContext.test(text(caption)))))
    .map((table) => descendants(table, tag("tr")).map((row) => descendants(row, (node) => /^(th|td)$/.test(node.tagName ?? ""))
      .map((cell) => [text(cell), attrs(cell, "colspan") ?? "", attrs(cell, "rowspan") ?? ""])));
  const links = new Map();
  for (const anchor of descendants(area, tag("a"))) {
    const label = text(anchor);
    const href = attrs(anchor, "href");
    if (!href || href.startsWith("#")) continue;
    let url;
    try { url = new URL(href, baseUrl); } catch { continue; }
    if (url.origin !== new URL(baseUrl).origin || !allowedDocLabel.test(label)) continue;
    if (url.protocol !== "https:" || url.username || url.password || excludedDocLabel.test(label)) continue;
    url.hash = "";
    let container = anchor.parentNode;
    let matchesContext = false;
    for (let depth = 0; container && container !== area && depth < 5; depth++, container = container.parentNode) {
      const context = text(container);
      if (context.length <= 350 && ["tr", "li", "p", "div", "section"].includes(container.tagName)
        && descendants(container, tag("a")).length <= 3 && matches(context)) {
        matchesContext = true;
        break;
      }
    }
    if (!matches(label) && !matches(title) && !matchesContext) continue;
    if (url.href !== baseUrl) links.set(url.href, label);
  }
  return {
    notes, notices, corrections, uncertainTerms: applicableTerms.length > 0, applicableTerms, standardTables,
    identity: descendants(area, (node) => /^(h1|h2|h3)$/.test(node.tagName ?? ""))
      .map(text).filter((value) => matches(value) || matches(title)),
    profileContext: trackProfile ? [
      text(context),
      descendants(area, (node) => Boolean(node.tagName))
        .map((node) => [node.tagName, attrs(node, "href"), attrs(node, "style"), attrs(node, "hidden"), attrs(node, "aria-hidden")]),
    ] : null,
    links: [...links.entries()].sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1),
    title,
  };
}

const allEvents = new Map([
  ["自由形・50m", "FR_50"], ["自由形・100m", "FR_100"], ["自由形・200m", "FR_200"],
  ["自由形・400m", "FR_400"], ["自由形・800m", "FR_800"], ["自由形・1500m", "FR_1500"],
  ["背泳ぎ・50m", "BK_50"], ["背泳ぎ・100m", "BK_100"], ["背泳ぎ・200m", "BK_200"],
  ["平泳ぎ・50m", "BR_50"], ["平泳ぎ・100m", "BR_100"], ["平泳ぎ・200m", "BR_200"],
  ["バタフライ・50m", "FL_50"], ["バタフライ・100m", "FL_100"], ["バタフライ・200m", "FL_200"],
  ["個人メドレー・200m", "IM_200"], ["個人メドレー・400m", "IM_400"],
  ["FR・4×50m", "FRR_4X50"], ["FR・4×100m", "FRR_4X100"],
  ["MR・4×50m", "MRR_4X50"], ["MR・4×100m", "MRR_4X100"],
]);

const allowedNote = new Set(["※1/100秒までを対象とする。", "※社会の情勢により、出場制限を行う場合がある。", "※ 社会の情勢により、出場制限を行う場合がある。"]);
const strokes = new Map([["自由形", "FR"], ["背泳ぎ", "BK"], ["平泳ぎ", "BR"], ["バタフライ", "FL"], ["個人メドレー", "IM"]]);
const layout = [["M", "SCM"], ["M", "LCM"], ["F", "SCM"], ["F", "LCM"]];

function ensure(condition, code) {
  if (!condition) throw new MonitorBlock(code);
}

function domExtract(html) {
  const doc = parse(html);
  const article = descendants(doc, hasClass("article-main"));
  const section = descendants(doc, hasClass("record-section"));
  ensure(article.length === 1 && section.length === 1, "layout");
  const region = article[0];
  const allowedText = (parent) => /^(h2|h3|p|th|td|a)$/.test(parent.tagName ?? "");
  for (const token of descendants(region, (node) => node.nodeName === "#text" && normalized(node.value))) {
    let parent = token.parentNode;
    while (parent && parent !== region && !allowedText(parent)) parent = parent.parentNode;
    ensure(parent && parent !== region, "notice");
  }
  const blocks = descendants(section[0], hasClass("block"));
  const actual = descendants(region, tag("table"));
  const allHeadings = descendants(region, tag("h3"));
  ensure(actual.length === blocks.length && allHeadings.every((heading) => blocks.some((block) => descendants(block, tag("h3")).includes(heading))), "layout");
  return {
    title: descendants(region, tag("h2")).map(text),
    notes: descendants(region, tag("p")).flatMap((node) => text(node).split(/ (?=※)/)).filter(Boolean),
    links: descendants(region, tag("a")).map((node) => [attrs(node, "href"), text(node)]),
    unsupported: descendants(region, (node) => (node.namespaceURI !== "http://www.w3.org/1999/xhtml" && Boolean(node.tagName))
      || /^(img|picture|svg|iframe|object|video|embed|script|template)$/.test(node.tagName ?? "")
      || attrs(node, "hidden") !== undefined || attrs(node, "style") !== undefined || attrs(node, "aria-hidden") !== undefined).length > 0,
    blocks: blocks.map((block) => {
      const heading = descendants(block, tag("h3"));
      const table = descendants(block, tag("table"));
      ensure(heading.length === 1 && table.length === 1, "layout");
      return {
        title: text(heading[0]),
        rows: descendants(table[0], tag("tr")).map((row) => descendants(row, (node) => /^(td|th)$/.test(node.tagName ?? ""))
          .map((cell) => [cell.tagName, text(cell), attrs(cell, "rowspan") ?? "", attrs(cell, "colspan") ?? ""])),
      };
    }),
  };
}

function matchesTags(html, name) {
  return [...html.matchAll(new RegExp(`<${name}(?=[\\s>])([^>]*)>([\\s\\S]*?)<\\/${name}\\s*>`, "gi"))];
}

function literalText(value) {
  ensure(!/<(?!br\s*\/?\s*>)/i.test(value) && !/&/.test(value), "layout");
  return normalized(value.replace(/<br\s*\/?\s*>/gi, " "));
}

// A strict token reader reads the original source, independent of DOM recovery and tree traversal.
function markupExtract(html) {
  const main = matchesTags(html, "main");
  ensure(main.length === 1 && main[0][2].includes('class="record-section repeat-field"'), "layout");
  const raw = main[0][2].split('<div class="article-main">')[1]?.split('<div class="side-container">')[0];
  ensure(raw, "layout");
  const blocks = [...raw.matchAll(/<h3(?=[\s>])[^>]*>([^<]*)<\/h3>\s*<table(?=[\s>])[^>]*>([\s\S]*?)<\/table>/gi)];
  ensure(blocks.length === matchesTags(raw, "table").length, "layout");
  return {
    title: matchesTags(raw, "h2").map((match) => literalText(match[2])),
    notes: matchesTags(raw, "p").flatMap((match) => literalText(match[2]).split(/ (?=※)/)).filter(Boolean),
    links: matchesTags(raw, "a").map((match) => [/\bhref="([^"]*)"/.exec(match[1])?.[1], literalText(match[2])]),
    unsupported: /<(?:img|picture|svg|iframe|object|video|embed|script|template)\b|<[^>]*\s(?:hidden|style|aria-hidden)(?=[\s=>])/i.test(raw),
    blocks: blocks.map((match) => ({
      title: normalized(match[1]),
      rows: matchesTags(match[2], "tr").map((row) => [...row[2].matchAll(/<(th|td)(?=[\s>])([^>]*)>([^<>]*)<\/\1>/gi)]
        .map((cell) => [cell[1], literalText(cell[3]), /\browspan="([^"]*)"/.exec(cell[2])?.[1] ?? "", /\bcolspan="([^"]*)"/.exec(cell[2])?.[1] ?? ""])),
    })),
  };
}

function ageRange(value) {
  if (value === "CS") return [17, 18];
  const match = /^(\d{1,2})(?:[~〜](\d{1,2}))?歳(以下)?$/.exec(value);
  ensure(match && !(match[2] && match[3]), "age");
  const lower = match[3] ? 0 : Number(match[1]);
  const upper = Number(match[2] ?? match[1]);
  ensure(upper >= lower && upper >= 9 && upper <= 16, "age");
  return [lower, upper];
}

function meetTime(input, eventCode) {
  const match = /^(?:(\d{1,2}):)?(\d{2})\.(\d{2})$/.exec(input);
  ensure(match && Number(match[2]) < 60, "time_format");
  const timeMs = (60 * Number(match[1] ?? "0") + Number(match[2])) * 1000 + Number(match[3]) * 10;
  const meters = Number(eventCode.split("_")[1].replace("4X", "")) * (eventCode.includes("4X") ? 4 : 1);
  ensure(timeMs > meters * 350 && timeMs < meters * 1400, "time_bounds");
  return timeMs;
}

function officialTitle(profile) {
  return profile.type === "joc-html"
    ? new RegExp(`^第${profile.round}回 (?:全国)?JOCジュニアオリンピックカップ${profile.kind}季水泳競技大会$`)
    : new RegExp(`^ジャパンオープン${profile.season}\\(50m\\)$`);
}

export function identifiesStandardEdition(html, profile) {
  const article = descendants(parse(html), hasClass("article-main"));
  if (article.length !== 1) return false;
  const titles = descendants(article[0], tag("h2")).map(text);
  return titles.length === 1 && officialTitle(profile).test(titles[0]);
}

function decodeDomRows(data, profile) {
  const ageGrouped = profile.type === "joc-html";
  const blockMap = ageGrouped ? allEvents : strokes;
  const baseColumn = ageGrouped ? "年齢" : "距離";
  const title = officialTitle(profile);
  ensure(data.title.length === 1 && title.test(data.title[0]), "edition_mismatch");
  ensure(!data.unsupported, "image_or_embed");
  ensure(data.notes.length > 0 && data.notes.every((note) => allowedNote.has(note)), "notice");
  ensure(data.links.length === blockMap.size && data.links.every(([href, caption], index) =>
    href === `#anc${index + 1}` && caption === data.blocks[index]?.title), "notice");
  ensure(data.blocks.length === blockMap.size, "layout");
  const output = [];
  const invalid = [];
  const seen = new Set();
  for (const block of data.blocks) {
    const eventOrStroke = blockMap.get(block.title);
    ensure(eventOrStroke && !seen.has(eventOrStroke), "event");
    seen.add(eventOrStroke);
    const [head, subhead, ...rows] = block.rows;
    ensure(head?.map((cell) => cell[1]).join() === [baseColumn, "男子", "女子"].join()
      && subhead?.map((cell) => cell[1]).join() === ["短水路", "長水路", "短水路", "長水路"].join()
      && head.every((cell, index) => cell[0] === "th" && cell[2] === (index === 0 ? "2" : "") && cell[3] === (index === 0 ? "" : "2"))
      && subhead.every((cell) => cell[0] === "th" && !cell[2] && !cell[3]), "course_layout");
    let last = -1;
    for (const row of rows) {
      ensure(row.length === 5 && row.every((cell, index) => cell[0] === (index === 0 ? "th" : "td") && !cell[2] && !cell[3]), "layout");
      const label = row[0][1];
      const [ageMin, ageMax] = ageGrouped ? ageRange(label) : [0, 99];
      const distance = ageGrouped ? null : /^(50|100|200|400|800|1500)m$/.exec(label);
      const eventCode = ageGrouped ? eventOrStroke : `${eventOrStroke}_${distance?.[1]}`;
      ensure(ageGrouped || [...allEvents.values()].includes(eventCode), "event");
      const order = ageGrouped ? ageMin : Number(distance?.[1]);
      ensure(order > last, ageGrouped ? "age" : "event");
      last = ageGrouped ? ageMax : order;
      for (const [index, [gender, course]] of layout.entries()) {
        const value = row[index + 1][1];
        if (value === "-----") continue;
        const scope = { eventCode, ageMin, ageMax, gender, course };
        try {
          output.push({ ...scope, timeMs: meetTime(value, eventCode) });
        } catch (error) {
          if (!(error instanceof MonitorBlock)) throw error;
          invalid.push({ scope, code: error.code });
        }
      }
    }
  }
  ensure(output.length + invalid.length === profile.rowCount, "coverage");
  if (invalid.length) {
    const result = new MonitorBlock(invalid[0].code);
    result.scopes = invalid.map(({ scope }) => scope);
    throw result;
  }
  return output;
}

function decodeMarkupRows(blocks, profile) {
  const rows = [];
  for (const block of blocks) {
    const groupLabels = block.rows[0].slice(1).flatMap(([, gender, , span]) => Array(Number(span)).fill(gender));
    const waterLabels = block.rows[1].map(([, water]) => water);
    const columns = waterLabels.map((water, index) => ({
      gender: { 男子: "M", 女子: "F" }[groupLabels[index]],
      course: { 短水路: "SCM", 長水路: "LCM" }[water],
    }));
    for (const [label, ...cells] of block.rows.slice(2)) {
      const ageLabel = label[1];
      const ageGrouped = profile.type === "joc-html";
      const bounds = !ageGrouped ? [0, 99] : ageLabel === "CS" ? [17, 18] : ageLabel.includes("以下") ? [0, Number.parseInt(ageLabel, 10)]
        : ageLabel.replace(/歳$/, "").split(/[~〜]/).map(Number);
      ensure(cells.length === columns.length && columns.every(({ gender, course }) => gender && course), "course_layout");
      for (const [index, [, value]] of cells.entries()) {
        if (value === "-----") continue;
        const minutesAndSeconds = value.split(":");
        const [seconds, hundredths] = minutesAndSeconds.pop().split(".").map(Number);
        const mins = Number(minutesAndSeconds[0] ?? 0);
        rows.push({
          eventCode: ageGrouped ? allEvents.get(block.title) : `${strokes.get(block.title)}_${Number.parseInt(ageLabel, 10)}`,
          ageMin: bounds[0], ageMax: bounds[1] ?? bounds[0],
          ...columns[index], timeMs: (mins * 6000 + seconds * 100 + hundredths) * 10,
        });
      }
    }
  }
  return rows;
}

export function extractStandardHtml(html, profile) {
  const dom = domExtract(html);
  const markup = markupExtract(html);
  ensure(JSON.stringify(dom) === JSON.stringify(markup), "extractor_mismatch");
  const rows = decodeDomRows(dom, profile);
  ensure(JSON.stringify(rows) === JSON.stringify(decodeMarkupRows(markup.blocks, profile)), "extractor_mismatch");
  return { rows, noteFingerprint: digest(JSON.stringify([dom.title, dom.notes, dom.links])), extractors: ["parse5-dom", "strict-markup"] };
}
