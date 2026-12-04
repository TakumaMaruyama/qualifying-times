import { createPublicKey, verify, type KeyObject } from "node:crypto";

const ISSUER = "https://token.actions.githubusercontent.com";
const KEYS_URL = `${ISSUER}/.well-known/jwks`;
const AUDIENCE = "standards-weekly";
const REPOSITORY_ID = "1169957951";
const REPOSITORY_OWNER_ID = "187926755";
const BRANCH = "refs/heads/main";
const WORKFLOW_REF = `TakumaMaruyama/qualifying-times/.github/workflows/standards-weekly.yml@${BRANCH}`;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const NUMERIC_ID = /^[1-9][0-9]{0,19}$/;
const KEY_CACHE_MS = 5 * 60_000;
const KEY_REFRESH_MIN_MS = 60_000;

export type WeeklyIdentity = {
  repositoryId: string;
  repositoryOwnerId: string;
  runId: string;
  runAttempt: number;
  eventName: "schedule" | "workflow_dispatch";
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function decodePart(part: string): Buffer | null {
  if (!BASE64URL.test(part)) return null;
  const bytes = Buffer.from(part, "base64url");
  return bytes.toString("base64url") === part ? bytes : null;
}

function decodeObject(part: string): Record<string, unknown> | null {
  const bytes = decodePart(part);
  if (!bytes) return null;
  return record(JSON.parse(bytes.toString("utf8")));
}

function validateClaims(payload: Record<string, unknown>, now: number): WeeklyIdentity | null {
  const { iss, aud, exp, iat, nbf, repository_id, repository_owner_id, ref, ref_type, workflow_ref, event_name, run_id, run_attempt } = payload;
  if (iss !== ISSUER || aud !== AUDIENCE || repository_id !== REPOSITORY_ID || repository_owner_id !== REPOSITORY_OWNER_ID
    || ref !== BRANCH || ref_type !== "branch" || workflow_ref !== WORKFLOW_REF
    || (event_name !== "schedule" && event_name !== "workflow_dispatch")) return null;

  const seconds = Math.floor(now / 1000);
  if (typeof exp !== "number" || typeof iat !== "number" || typeof nbf !== "number"
    || ![exp, iat, nbf].every(Number.isSafeInteger)
    || exp <= seconds || exp <= iat || exp <= nbf || nbf > seconds + 30 || iat > seconds + 30) return null;

  if (typeof run_id !== "string" || !NUMERIC_ID.test(run_id)
    || typeof run_attempt !== "string" || !NUMERIC_ID.test(run_attempt)) return null;
  const attempt = Number(run_attempt);
  if (!Number.isSafeInteger(attempt) || attempt > 2147483647) return null;

  return {
    repositoryId: repository_id, repositoryOwnerId: repository_owner_id,
    runId: run_id, runAttempt: attempt, eventName: event_name,
  };
}

function readKey(value: unknown): { id: string; key: KeyObject } | null {
  const jwk = record(value);
  if (!jwk || jwk.kty !== "RSA" || jwk.use !== "sig" || jwk.alg !== "RS256" || typeof jwk.kid !== "string"
    || typeof jwk.n !== "string" || typeof jwk.e !== "string") return null;
  try {
    const key = createPublicKey({ format: "jwk", key: { kty: "RSA", n: jwk.n, e: jwk.e } });
    return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 ? { id: jwk.kid, key } : null;
  } catch {
    return null;
  }
}

export function createWeeklyAuthorizer({ fetcher = fetch, now = Date.now }: {
  fetcher?: typeof fetch;
  now?: () => number;
} = {}) {
  let keys = new Map<string, KeyObject>();
  let expiresAt = 0;
  let refreshAfter = 0;
  let refreshing: Promise<void> | null = null;

  async function refreshKeys() {
    const response = await fetcher(KEYS_URL, {
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return;
    const body = record(await response.json());
    if (!body || !Array.isArray(body.keys) || body.keys.length > 100) return;
    const refreshed = new Map<string, KeyObject>();
    for (const value of body.keys) {
      const entry = readKey(value);
      if (!entry || refreshed.has(entry.id)) continue;
      refreshed.set(entry.id, entry.key);
    }
    if (!refreshed.size) return;
    keys = refreshed;
    expiresAt = now() + KEY_CACHE_MS;
  }

  async function signingKey(kid: string) {
    const time = now();
    if (time < expiresAt && keys.has(kid)) return keys.get(kid);
    if (!refreshing && time >= refreshAfter) {
      // Coalesce concurrent requests and bound refreshes for attacker-supplied key IDs.
      refreshAfter = time + KEY_REFRESH_MIN_MS;
      refreshing = refreshKeys().catch(() => {}).finally(() => { refreshing = null; });
    }
    if (refreshing) await refreshing;
    return now() < expiresAt ? keys.get(kid) : undefined;
  }

  return async function authorize(request: Request): Promise<WeeklyIdentity | null> {
    const authorization = request.headers.get("authorization");
    if (!authorization || authorization.length > 8_192 || !authorization.startsWith("Bearer ")) return null;
    const parts = authorization.slice("Bearer ".length).split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedClaims, encodedSignature] = parts;
    try {
      const header = decodeObject(encodedHeader);
      if (!header || header.alg !== "RS256" || header.typ !== "JWT" || typeof header.kid !== "string"
        || header.kid.length > 128 || !BASE64URL.test(header.kid)
        || ["crit", "jku", "jwk", "x5u", "b64"].some((parameter) => parameter in header)) return null;

      const claims = decodeObject(encodedClaims);
      const signature = decodePart(encodedSignature);
      if (!claims || !signature || !validateClaims(claims, now())) return null;

      const key = await signingKey(header.kid);
      if (!key || !verify("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedClaims}`, "ascii"), key, signature)) return null;
      return validateClaims(claims, now());
    } catch {
      return null;
    }
  };
}

export const authorizeWeeklyRequest = createWeeklyAuthorizer();
