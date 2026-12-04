import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { createWeeklyAuthorizer } from "@/lib/weekly-auth";

const NOW = 1_796_346_000_000;
const SECONDS = NOW / 1000;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256", kid: "local-key" };
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "standards-weekly",
  repository_id: "1169957951",
  repository_owner_id: "187926755",
  ref: "refs/heads/main",
  ref_type: "branch",
  workflow_ref: "TakumaMaruyama/qualifying-times/.github/workflows/standards-weekly.yml@refs/heads/main",
  event_name: "schedule",
  run_id: "10000000",
  run_attempt: "2",
  iat: SECONDS - 10,
  nbf: SECONDS - 10,
  exp: SECONDS + 300,
};

function request(changes: Record<string, unknown> = {}, options: { header?: Record<string, unknown>; signed?: boolean } = {}) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ typ: "JWT", kid: key.kid, alg: key.alg, ...options.header });
  const payload = encode({ ...claims, ...changes });
  const input = `${header}.${payload}`;
  const signature = options.signed === false ? Buffer.from("incorrect") : sign("RSA-SHA256", Buffer.from(input), privateKey);
  return new Request("https://local.invalid/api/monitor/weekly", { headers: {
    Authorization: `Bearer ${input}.${signature.toString("base64url")}`,
  } });
}

function fixture() {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ keys: [key] }));
  return { fetcher, authorize: createWeeklyAuthorizer({ now: () => NOW, fetcher }) };
}

describe("weekly OIDC authentication", () => {
  it("accepts only a properly signed scheduled or main manual identity", async () => {
    const { authorize, fetcher } = fixture();
    expect(await authorize(request())).toEqual({
      repositoryId: "1169957951", repositoryOwnerId: "187926755", eventName: "schedule", runId: "10000000", runAttempt: 2,
    });
    expect(await authorize(request({ event_name: "workflow_dispatch" }))).toMatchObject({ eventName: "workflow_dispatch" });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://token.actions.githubusercontent.com/.well-known/jwks",
      expect.objectContaining({ redirect: "error", credentials: "omit" }));
  });

  it.each([
    { iss: "https://unknown.example" }, { aud: "wrong" }, { repository_id: "10" }, { repository_owner_id: "11" },
    { ref: "refs/heads/test" }, { ref_type: "tag" }, { workflow_ref: "wrong" }, { event_name: "pull_request" },
    { run_id: "bad" }, { run_attempt: "0" }, { run_attempt: "9007199254740993" },
    { exp: SECONDS }, { iat: SECONDS + 60 }, { nbf: SECONDS + 60 },
  ])("rejects an out-of-policy claim without contacting GitHub %j", async (changes) => {
    const { authorize, fetcher } = fixture();
    expect(await authorize(request(changes))).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed on substituted keys, unknown algorithms, unavailable keys and invalid signatures", async () => {
    const { authorize, fetcher } = fixture();
    expect(await authorize(request({}, { header: { jku: "https://unknown.example" } }))).toBeNull();
    expect(await authorize(request({}, { header: { alg: "HS256" } }))).toBeNull();
    expect(await authorize(request({}, { signed: false }))).toBeNull();
    expect(await authorize(request({}, { header: { kid: "unknown" } }))).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const unavailable = createWeeklyAuthorizer({ now: () => NOW, fetcher: async () => new Response(null, { status: 503 }) });
    expect(await unavailable(request())).toBeNull();
  });
});
