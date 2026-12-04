import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { monitorSources } from "../data/monitor-sources.mjs";
import { weeklyMonitorSources } from "../src/lib/monitor-observation.mjs";
import { createWeeklyTransport, gatherWeeklySources, runWeeklyMonitor } from "./monitor-weekly.mjs";

const sourceAt = (id, host = "one.example") => ({ id, title: id, url: `https://${host}/${id}/` });
const html = (body) => new Response("<!doctype html><html><main>" + body + "</main></html>", { headers: { "Content-Type": "text/html" } });
const document = (body) => new Response("%PDF-1.7 " + body, { headers: { "Content-Type": "application/pdf" } });
const proof = (id, n = "a") => ({ id, status: "ok", fingerprint: n.repeat(64) });
const failed = (id) => ({ id, status: "failed" });

const noWait = async () => {};

test("checks all 62 HTTPS registrations and excludes the manual source", () => {
  assert.equal(monitorSources.length, 63);
  assert.equal(weeklyMonitorSources.length, 62);
  assert.ok(weeklyMonitorSources.every(({url}) => new URL(url).protocol === "https:"));
  assert.ok(!weeklyMonitorSources.some(({id}) => id === "kirara-cup"));
});

test("the cloud JSON contains the same registrations and manual-only flag", () => {
  const snapshot = readFileSync(new URL("../data/monitor-sources.json", import.meta.url), "utf8");
  const sources = JSON.parse(snapshot);
  assert.deepEqual(sources, monitorSources);
  assert.deepEqual(sources.filter(({ manualOnly }) => manualOnly).map(({ id }) => id), ["kirara-cup"]);
});

test("the GitHub command rejects the former scheduled production path", () => {
  const result = spawnSync(process.execPath, ["scripts/monitor-weekly.mjs", "--report"], { env: {
    GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule", STANDARDS_WEEKLY_ENABLED: "true",
    GITHUB_REPOSITORY: "TakumaMaruyama/qualifying-times", GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: "TakumaMaruyama/qualifying-times/.github/workflows/standards-weekly.yml@refs/heads/main",
  }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
});

test("raw PDF replacement, notes and standard table edits change the digest even at stable URLs", async () => {
  const source = sourceAt("first");
  const text = '<h2>参加標準記録</h2><a href="/standard.pdf">参加標準記録表</a><table class="record-table"><tr><td>22.28</td></tr></table>';
  const collect = async (content = text, paper = "old") => (await gatherWeeklySources([source], async (url) =>
    url.endsWith(".pdf") ? document(paper) : html(content)))[0].fingerprint;
  const baseline = await collect();
  assert.match(baseline, /^[a-f0-9]{64}$/);
  assert.equal(await collect(text + "<script>visitors++</script>"), baseline);
  assert.notEqual(await collect(text, "revised"), baseline);
  assert.notEqual(await collect(text.replace("22.28", "22.27")), baseline);
  assert.notEqual(await collect(text + "<p>参加標準記録を訂正しました。</p>"), baseline);
  assert.notEqual(await collect(text + "<p>高校生以下のみ</p>"), baseline);
  assert.notEqual(await collect(text + "<p>長水路のみ</p>"), baseline);
});

test("an official HTML layout also tracks qualification wording in anchor labels and visibility of the table", async () => {
  const source = { ...sourceAt("eligible"), profile: { type: "japan-open-html" } };
  const content = '<article><a href="#anc1">自由形</a><table class="record-table"><tr><td>22.28</td></tr></table></article>';
  async function fingerprint(markup) {
    return (await gatherWeeklySources([source], async () => html(markup)))[0].fingerprint;
  }
  const initial = await fingerprint(content);
  assert.notEqual(await fingerprint(content.replace("自由形", "高校生以下のみ")), initial);
  assert.notEqual(await fingerprint(content + "<h3>高校生以下のみ</h3>"), initial);
  assert.notEqual(await fingerprint(content.replace("<table", "<table hidden")), initial);
  assert.equal(await fingerprint(content + "<script>visitors++</script>"), initial);
});

test("checks all qualifying linked attachments within the bound and ignores unregistered cross-host documents", async () => {
  const source = sourceAt("second");
  const paths = Array.from({ length: 4 }, (_, i) => `https://one.example/${i}.pdf`);
  const fetches = [];
  const [observed] = await gatherWeeklySources([source], async (url) => {
    fetches.push(url);
    if (url === source.url) return html(paths.map((path) => `<a href="${path}">参加標準記録表</a>`).join("")
      + '<a href="https://other.example/unregistered.pdf">参加標準記録表</a>');
    return document("unchanged");
  });
  assert.equal(observed.status, "ok");
  assert.deepEqual(fetches, [source.url, ...paths]);
});

test("limits simultaneous requests to the same host", async () => {
  let active = 0;
  let peak = 0;
  const results = await gatherWeeklySources(Array.from({ length: 7 }, (_, i) => sourceAt(String(i))), async () => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return html("<h2>参加標準記録</h2>");
  });
  assert.equal(peak, 2);
  assert.equal(results.filter(({status}) => status === "ok").length, 7);
});

test("reports once, verifies changed rows, and retries only failed retrieval or local verification", async () => {
  const sources = ["changed", "missed", "stable", "mismatch"].map((id) => sourceAt(id));
  const received = [];
  const batches = [];
  let pings = 0;
  const outcome = await runWeeklyMonitor({ sources, pause: noWait, heartbeat: async () => { pings++; },
    gather: async (selected) => {
      batches.push(selected.map(({ id }) => id));
      return batches.length === 1 ? [proof("changed"), failed("missed"), proof("stable"), proof("mismatch")]
        : [proof("missed", "b"), proof("mismatch", "c")];
    },
    request: async (phase, values) => {
      received.push([phase, values.map(({ id }) => id)]);
      if (phase === "report") return { changedSourceIds: ["changed", "mismatch"], retrySourceIds: ["missed"] };
      if (phase === "retry") return { changedSourceIds: ["missed", "mismatch"], retrySourceIds: [] };
      if (phase === "finish") return { status: "complete", mode: "production", sourceCount: 4, failedCount: 0 };
      return { status: values[0].id === "mismatch" && values[0].fingerprint.startsWith("a") ? "mismatch" : "verified" };
    },
  });
  assert.deepEqual(batches, [["changed", "missed", "stable", "mismatch"], ["missed", "mismatch"]]);
  assert.deepEqual(received, [["report", batches[0]], ["verify", ["changed"]], ["verify", ["mismatch"]], ["retry", batches[1]],
    ["verify", ["missed"]], ["verify", ["mismatch"]], ["finish", []]]);
  assert.equal(pings, 1);
  assert.equal(outcome.retrySources, 2);
});

test("ongoing verification is resent unchanged, and incomplete or trial runs never ping", async () => {
  for (const mode of ["trial", "production"]) {
    let checks = 0;
    const record = proof("only");
    const final = await runWeeklyMonitor({ sources: [sourceAt("only")], gather: async () => [record], pause: noWait,
      heartbeat: async () => assert.fail("unexpected success ping"), request: async (phase, values) => {
        if (phase === "report") return { changedSourceIds: ["only"], retrySourceIds: [] };
        if (phase === "verify") {
          checks++;
          assert.deepEqual(values, [record]);
          return { status: mode === "trial" ? "verified" : "pending" };
        }
        assert.equal(phase, "finish");
        return { status: mode === "trial" ? "complete" : "incomplete", mode, sourceCount: 1, failedCount: 0 };
      },
    });
    assert.equal(checks, mode === "trial" ? 1 : 3);
    assert.equal(final.status, mode === "trial" ? "complete" : "incomplete");
  }
});

test("a manual report cannot send a success ping for a production response", async () => {
  await assert.rejects(() => runWeeklyMonitor({
    sources: [], gather: async () => [], trialOnly: true, heartbeat: async () => assert.fail("unexpected success ping"),
    request: async (phase) => phase === "report" ? { mode: "trial", changedSourceIds: [], retrySourceIds: [] }
      : { status: "complete", mode: "production", sourceCount: 0, failedCount: 0 },
  }), /must remain in trial mode/);
});

test("an earlier pending verification can finish after retry and a busy outbox does not repeat the success ping", async () => {
  const sources = [sourceAt("pending"), sourceAt("retry")];
  let verificationAttempts = 0;
  let receipts = 0;
  let pings = 0;
  const outcome = await runWeeklyMonitor({
    sources, pause: noWait, heartbeat: async () => { pings++; }, gather: async (batch) =>
      batch.length === 2 ? [proof("pending"), failed("retry")] : [proof("retry", "b")],
    request: async (phase, values) => {
      if (phase === "report") return { changedSourceIds: ["pending"], retrySourceIds: ["retry"] };
      if (phase === "retry") return { changedSourceIds: ["pending", "retry"] };
      if (phase === "verify") {
        if (values[0].id === "pending" && ++verificationAttempts <= 3) return { status: "pending" };
        return { status: "verified" };
      }
      return { status: "complete", mode: "production", sourceCount: 2, failedCount: 0,
        notification: { status: ++receipts === 1 ? "busy" : "sent" } };
    },
  });
  assert.equal(verificationAttempts, 4);
  assert.equal(receipts, 2);
  assert.equal(pings, 1);
  assert.equal(outcome.notification, "sent");
});

test("OIDC uses the fixed audience, replays server errors verbatim and omits credentials from the heartbeat", async () => {
  const env = {
    STANDARDS_WEEKLY_REPORT_URL: "https://app.example/api/monitor/weekly",
    STANDARDS_WEEKLY_HEARTBEAT_URL: "https://status.example/opaque",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/oidc?already=1",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "mint-token", GITHUB_RUN_ID: "557", GITHUB_RUN_ATTEMPT: "2",
  };
  const bodies = [];
  const http = async (url, init) => {
    assert.equal(init.redirect, "error");
    if (url.hostname.startsWith("pipelines.")) {
      assert.equal(url.searchParams.get("audience"), "standards-weekly");
      assert.equal(init.headers.Authorization, "Bearer mint-token");
      return Response.json({ value: "header.claims.signature" });
    }
    if (url.hostname === "status.example") {
      assert.equal(init.headers, undefined);
      return new Response("ok");
    }
    assert.equal(init.headers.Authorization, "Bearer header.claims.signature");
    bodies.push(init.body);
    return bodies.length === 1 ? new Response(null, { status: 503 }) : Response.json({ done: true });
  };
  const transport = createWeeklyTransport(env, http, noWait);
  assert.deepEqual(await transport.request("report", [proof("only")]), { done: true });
  assert.equal(bodies[0], bodies[1]);
  assert.deepEqual(JSON.parse(bodies[0]), { runId: "557", runAttempt: 2, phase: "report", sources: [proof("only")] });
  await transport.heartbeat();
  const withoutHeartbeat = createWeeklyTransport({ ...env, STANDARDS_WEEKLY_HEARTBEAT_URL: undefined },
    async () => assert.fail("an absent optional heartbeat must not make a request"), noWait);
  await withoutHeartbeat.heartbeat();
  assert.throws(() => createWeeklyTransport({ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: "https://other.example" }, http, noWait));
  assert.throws(() => createWeeklyTransport({ ...env, STANDARDS_WEEKLY_REPORT_URL: "https://app.example/invalid" }, http, noWait));
});
