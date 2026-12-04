import { pathToFileURL } from "node:url";
import { fetchOfficialAsset } from "../src/lib/monitor-fetch.mjs";
import { collectMonitorObservation, weeklyMonitorSources } from "../src/lib/monitor-observation.mjs";

const audience = "standards-weekly";
const sha256 = /^[a-f0-9]{64}$/;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const canonicalRepository = "TakumaMaruyama/qualifying-times";
const canonicalWorkflow = canonicalRepository + "/.github/workflows/standards-weekly.yml@refs/heads/main";

export async function gatherWeeklySources(sources, fetcher = fetch) {
  const pending = sources.entries();
  const results = Array(sources.length);
  const hosts = new Map();
  async function fetchAsset(url, deadline) {
    const host = new URL(url).hostname;
    const state = hosts.get(host) ?? { active: 0, waiting: [] };
    hosts.set(host, state);
    if (state.active === 2) await new Promise((resolve) => state.waiting.push(resolve));
    else state.active++;
    try {
      return await fetchOfficialAsset(url, { fetcher, force: true, deadline });
    } finally {
      const next = state.waiting.shift();
      if (next) next();
      else if (--state.active === 0) hosts.delete(host);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sources.length) }, async () => {
    for (const [index, source] of pending) {
      try {
        const deadline = AbortSignal.timeout(25_000);
        const observed = await collectMonitorObservation({
          source, fetchAsset: (url) => fetchAsset(url, deadline),
        });
        results[index] = { id: source.id, status: "ok", fingerprint: observed.watchFingerprint };
      } catch {
        results[index] = { id: source.id, status: "failed" };
      }
    }
  }));
  return results;
}

function selectIds(value, candidates) {
  if (!Array.isArray(value) || value.some((id) => !candidates.has(id)) || new Set(value).size !== value.length) {
    throw new Error("Invalid weekly monitor response");
  }
  return value;
}

export async function runWeeklyMonitor({ request, gather = gatherWeeklySources, sources = weeklyMonitorSources, heartbeat, pause = delay, trialOnly = false }) {
  const byId = new Map(sources.map((source) => [source.id, source]));
  function checkMode(response) {
    if (trialOnly && response.mode !== "trial") throw new Error("Manual monitor must remain in trial mode");
  }
  async function verify(ids, results) {
    const retries = [];
    for (const id of ids) {
      const observed = results.get(id);
      let status = "pending";
      for (let attempt = 0; status === "pending" && attempt < 3; attempt++) {
        if (attempt) await pause(3000 * attempt);
        const response = await request("verify", [observed]);
        checkMode(response);
        ({ status } = response);
      }
      if (status === "mismatch" || status === "failed") retries.push(id);
      else if (status !== "verified" && status !== "pending") throw new Error("Invalid monitor verification response");
    }
    return retries;
  }

  const first = await gather(sources);
  const reported = await request("report", first);
  checkMode(reported);
  const good = new Map(first.filter((item) => item.status === "ok").map((item) => [item.id, item]));
  const failed = new Set(first.filter((item) => item.status === "failed").map((item) => item.id));
  const verificationFailures = await verify(selectIds(reported.changedSourceIds, good), good);
  const retryIds = new Set([...selectIds(reported.retrySourceIds, failed), ...verificationFailures]);
  if (retryIds.size > 0) {
    if (!verificationFailures.length) await pause(5000);
    const retried = await gather([...retryIds].map((id) => byId.get(id)));
    const received = await request("retry", retried);
    checkMode(received);
    const corrected = new Map(good);
    for (const item of retried) {
      if (item.status === "ok") corrected.set(item.id, item);
      else corrected.delete(item.id);
    }
    await verify(selectIds(received.changedSourceIds, corrected), corrected);
  }
  const final = await request("finish", []);
  checkMode(final);
  if (!["complete", "incomplete"].includes(final.status) || !["production", "trial"].includes(final.mode)
    || final.sourceCount !== first.length || (final.status === "complete" && final.failedCount !== 0)) {
    throw new Error("Invalid weekly monitor finish response");
  }
  if (final.status === "complete" && final.mode === "production") await heartbeat();
  let notification = final.notification?.status;
  if (final.mode === "production" && ["pending", "busy"].includes(notification)) {
    await pause(notification === "pending" ? 65_000 : 3000);
    try {
      const replay = await request("finish", []);
      if (replay.mode === final.mode && replay.status === final.status) notification = replay.notification?.status ?? notification;
    } catch {
      // The outbox retains the unsent alert. The completed sweep receipt is already committed.
    }
  }
  return {
    status: final.status,
    mode: final.mode,
    sources: first.length,
    retrySources: retryIds.size,
    failedSources: Number.isSafeInteger(final.failedCount) ? final.failedCount : undefined,
    notification: ["disabled", "sent", "pending", "busy"].includes(notification) ? notification : undefined,
  };
}

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Invalid monitor URL");
  return url;
}

async function requestWithRetry(send, pause) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await send();
    } catch {
      if (attempt === 2) throw new Error("Weekly monitor connection failed");
    }
    if (response?.ok) return response;
    if (response) {
      await response.body?.cancel();
      if (response.status < 500 && ![408, 425, 429].includes(response.status)) throw new Error("Weekly monitor request rejected");
    }
    if (attempt < 2) await pause(2000 * (attempt + 1));
  }
  throw new Error("Weekly monitor unavailable");
}

export function createWeeklyTransport(env, fetcher = fetch, pause = delay) {
  const endpoint = httpsUrl(env.STANDARDS_WEEKLY_REPORT_URL);
  const tokenEndpoint = httpsUrl(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  if (!tokenEndpoint.hostname.endsWith(".actions.githubusercontent.com") || endpoint.pathname !== "/api/monitor/weekly" || endpoint.search) {
    throw new Error("Invalid monitor URL");
  }
  tokenEndpoint.searchParams.set("audience", audience);
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const runId = env.GITHUB_RUN_ID;
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!requestToken || !/^\d+$/.test(runId ?? "") || !Number.isSafeInteger(runAttempt) || runAttempt < 1) throw new Error("Incomplete workflow identity");

  let token;
  let fetchedAt = 0;
  async function getToken() {
    if (token && Date.now() - fetchedAt < 60_000) return token;
    const response = await requestWithRetry(() => fetcher(tokenEndpoint, {
      headers: { Authorization: "Bearer " + requestToken }, redirect: "error", signal: AbortSignal.timeout(8000),
    }), pause);
    const { value } = await response.json();
    if (typeof value !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) throw new Error("Invalid OIDC response");
    token = value;
    fetchedAt = Date.now();
    return value;
  }

  async function request(phase, sources) {
    if (sources.some((result) => result.status === "ok" && !sha256.test(result.fingerprint))) throw new Error("Invalid observation");
    const body = JSON.stringify({ runId, runAttempt, phase, sources });
    const response = await requestWithRetry(async () => fetcher(endpoint, {
      method: "POST", body, headers: { "Content-Type": "application/json", Authorization: "Bearer " + await getToken() },
      redirect: "error", signal: AbortSignal.timeout(50_000),
    }), pause);
    return response.json();
  }

  async function heartbeat() {
    const endpoint = env.STANDARDS_WEEKLY_HEARTBEAT_URL?.trim();
    if (!endpoint) return;
    const url = httpsUrl(endpoint);
    const response = await requestWithRetry(() => fetcher(url, { redirect: "error", signal: AbortSignal.timeout(8000) }), pause);
    await response.body?.cancel();
  }
  return { request, heartbeat };
}

async function main(args, env) {
  if (args[0] === "--dry-run" || args[0] === "--scan") {
    const selected = args[1] ? weeklyMonitorSources.filter(({ id }) => id === args[1]) : weeklyMonitorSources;
    if (args.length > 2 || !selected.length) throw new Error("Invalid dry-run source");
    const results = await gatherWeeklySources(selected);
    const failedIds = results.filter(({ status }) => status === "failed").map(({ id }) => id);
    if (args[0] === "--scan") console.log(JSON.stringify({ sources: results }));
    else console.log(JSON.stringify({ mode: "dry-run", sources: results.length, succeeded: results.length - failedIds.length, failed: failedIds.length, failedIds }));
    if (failedIds.length > 0) process.exitCode = 1;
    return;
  }
  const isTrial = env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.STANDARDS_WEEKLY_TRIAL_ENABLED === "true";
  if (args.length !== 1 || args[0] !== "--report" || env.GITHUB_ACTIONS !== "true" || !isTrial
    || env.GITHUB_REPOSITORY !== canonicalRepository
    || env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_WORKFLOW_REF !== canonicalWorkflow) {
    throw new Error("The report command requires the manual trial workflow on the protected branch");
  }
  const receipt = await runWeeklyMonitor({ ...createWeeklyTransport(env), trialOnly: true });
  console.log(JSON.stringify(receipt));
  if (receipt.status !== "complete") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch {
    console.error("週次監視を完了できませんでした。実行経路・環境変数・受付の状態を確認してください。");
    process.exitCode = 1;
  }
}
