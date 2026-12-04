import { digest, MonitorBlock } from "./monitor-parse.mjs";

const maxSize = 8 * 1024 * 1024;
const fullRefreshMs = 60 * 60 * 1000;

function officialUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new MonitorBlock("insecure_url");
  url.hash = "";
  return url;
}

export function canonicalUrl(value) {
  return officialUrl(value).href;
}

async function readBounded(response) {
  if (Number(response.headers.get("content-length")) > maxSize || !response.body) {
    await response.body?.cancel();
    throw new MonitorBlock("file_size");
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxSize) {
      await reader.cancel();
      throw new MonitorBlock("file_size");
    }
    parts.push(value);
  }
  if (!size) throw new MonitorBlock("file_size");
  return Buffer.concat(parts, size);
}

function identify(body, header) {
  if (body.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (body[0] === 255 && body[1] === 216 && body[2] === 255) return "image/jpeg";
  if (/^text\/html\b/i.test(header) && /<html[\s>]|<!doctype\s+html|<head[\s>]/i.test(body.subarray(0, 2048).toString("ascii"))) {
    return header.length < 100 && /^text\/html(?:;\s*charset=[a-z0-9_-]+)?$/i.test(header) ? header : "text/html";
  }
  return "application/octet-stream";
}

export async function fetchOfficialAsset(url, { fetcher, cached, force = false, deadline }) {
  const original = officialUrl(url);
  const conditional = !force && cached && cached.lastFullAt && Date.now() - new Date(cached.lastFullAt).getTime() < fullRefreshMs;
  const headers = new Headers({ Accept: "text/html,application/pdf,image/png,image/jpeg;q=0.8,*/*;q=0.1" });
  if (conditional) {
    if (cached.etag) headers.set("If-None-Match", cached.etag);
    if (cached.lastModified) headers.set("If-Modified-Since", cached.lastModified);
  } else {
    headers.set("Cache-Control", "no-cache");
  }
  const timeout = AbortSignal.timeout(8000);
  const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
  let address = original;
  for (let hop = 0; hop <= 3; hop++) {
    const response = await fetcher(address.href, { headers, signal, redirect: "manual", cache: "no-store", credentials: "omit" });
    if (response.status === 304) {
      if (!conditional || (!cached.etag && !cached.lastModified)) throw new MonitorBlock("invalid_revalidation");
      return { ...cached, observedAt: new Date(), revalidated: true };
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new MonitorBlock("redirect");
      const next = officialUrl(new URL(location, address).href);
      if (next.origin !== original.origin) throw new MonitorBlock("redirect");
      address = next;
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new MonitorBlock("fetch_failed");
    }
    const body = await readBounded(response);
    return {
      url: original.href,
      finalUrl: address.href,
      sha256: digest(body),
      body,
      mediaType: identify(body, response.headers.get("content-type") ?? ""),
      etag: address.href === original.href ? response.headers.get("etag")?.slice(0, 500) ?? null : null,
      lastModified: address.href === original.href ? response.headers.get("last-modified")?.slice(0, 100) ?? null : null,
      observedAt: new Date(),
      revalidated: false,
    };
  }
  throw new MonitorBlock("redirect");
}

export function decodeHtml(asset) {
  if (!asset.mediaType.startsWith("text/html")) return null;
  const charset = /charset=([\w-]+)/i.exec(asset.mediaType)?.[1]
    ?? /charset=["']?([\w-]+)/i.exec(asset.body.subarray(0, 4096).toString("ascii"))?.[1]
    ?? "UTF-8";
  try {
    return new TextDecoder(charset, { fatal: true }).decode(asset.body);
  } catch {
    throw new MonitorBlock("encoding");
  }
}
