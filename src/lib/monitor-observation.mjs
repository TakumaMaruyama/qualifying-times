import { monitorSources } from "../../data/monitor-sources.mjs";
import { canonicalUrl, decodeHtml } from "./monitor-fetch.mjs";
import { digest, htmlSummary, MonitorBlock } from "./monitor-parse.mjs";

export const weeklyMonitorSources = monitorSources.filter((source) => !source.manualOnly);
const isPdfPath = (url) => /\.pdf$/i.test(new URL(url).pathname);

export function fingerprintMonitorObservation(summaries, assets) {
  const html = summaries.map(({ url, finalUrl, summary }) => [
    url, finalUrl, summary.identity, summary.notes, summary.links, summary.standardTables, summary.profileContext,
  ]);
  const documents = assets.filter(({ mediaType }) => !/^text\/html\b/i.test(mediaType))
    .map(({ url, finalUrl, sha256, mediaType }) => [url, finalUrl, mediaType, sha256]);
  return digest(JSON.stringify([html, documents]));
}

export async function collectMonitorObservation({ source, fetchAsset, observe }) {
  const assets = [];
  const visited = new Set();
  async function read(document) {
    const url = canonicalUrl(document.url);
    if (visited.has(url)) return null;
    visited.add(url);
    const fetched = await fetchAsset(url);
    const asset = { ...fetched, title: document.title, pages: document.pages };
    assets.push(asset);
    await observe?.(asset);
    if (isPdfPath(url) && fetched.mediaType !== "application/pdf") throw new MonitorBlock("unsupported_format");
    return asset;
  }

  const main = await read(source);
  const html = decodeHtml(main);
  const summarize = (value, asset, trackProfile = false) => ({
    url: asset.url, finalUrl: asset.finalUrl, summary: htmlSummary(value, asset.finalUrl ?? asset.url, source.match, trackProfile),
  });
  const summaries = html === null ? [] : [summarize(html, main, Boolean(source.profile))];
  for (const document of [...(source.notices ?? []), ...(source.documents ?? [])]) {
    const notice = await read(document);
    const noticeHtml = notice && decodeHtml(notice);
    if (noticeHtml) summaries.push(summarize(noticeHtml, notice));
  }

  // Follow only explicitly qualifying, same-origin PDF links recognized on the registered pages.
  // Failing the source rather than omitting extra links keeps a partial observation from becoming a baseline.
  const linkedPdfs = new Map(summaries.flatMap(({ summary }) => summary.links)
    .filter(([url]) => !visited.has(url) && isPdfPath(url)));
  if (linkedPdfs.size > 16) throw new MonitorBlock("attachment_limit");
  for (const [url, title] of linkedPdfs) await read({ url, title });

  return {
    main, html, assets,
    fingerprint: digest(JSON.stringify(assets.map(({ url, sha256 }) => [url, sha256]))),
    watchFingerprint: fingerprintMonitorObservation(summaries, assets),
    applicableTerms: summaries.flatMap(({ summary }) => summary.applicableTerms),
    alert: summaries.some(({ summary }) => summary.notices.length) ? "notice" : null,
    corrections: summaries.flatMap(({ summary }) => summary.corrections),
    uncertainTerms: summaries.some(({ summary }) => summary.uncertainTerms),
  };
}
