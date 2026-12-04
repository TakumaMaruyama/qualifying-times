// @vitest-environment node

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof drizzle> | null }));
vi.mock("@/db/client", () => ({ get db() { return state.db; } }));

import * as cheer from "@/app/api/cheer/route";

let database: PGlite;
beforeAll(async () => {
  database = await PGlite.create();
  await database.exec(readFileSync(new URL("../drizzle/0006_lonely_union_jack.sql", import.meta.url), "utf8"));
  state.db = drizzle(database);
});
beforeEach(async () => { await database.exec("TRUNCATE cheer_clicks"); });
afterEach(() => vi.useRealTimers());
afterAll(async () => { await database?.close(); });

function request(method: "GET" | "PUT" | "POST", cookie?: string) {
  return new NextRequest("https://example.test/api/cheer", { method, headers: cookie ? { cookie } : undefined });
}

describe("cheer API", () => {
  it("keeps parallel cookie-less status reads passive even for pages running the previous client", async () => {
    const statuses = await Promise.all([cheer.GET(request("GET")), cheer.GET(request("GET"))]);
    for (const status of statuses) {
      expect(status.headers.get("set-cookie")).toBeNull();
      expect(await status.json()).toMatchObject({ totalCount: 0, canCheer: false, hasIdentity: false });
    }
  });

  it("rejects both simultaneous posts without a returned cookie before any database insert", async () => {
    const posts = await Promise.all([cheer.POST(request("POST")), cheer.POST(request("POST"))]);
    expect((await database.query("SELECT count(*)::int AS count FROM cheer_clicks")).rows).toEqual([{ count: 0 }]);
    expect(posts.map((post) => post.status)).toEqual([409, 409]);
    expect(posts.map((post) => post.headers.get("set-cookie"))).toEqual([null, null]);
  });

  it("issues an anonymous cookie separately and counts only one concurrent click after it is returned", async () => {
    const setUp = cheer.PUT(request("PUT"));
    const cookieHeader = setUp.headers.get("set-cookie");
    const cookie = cookieHeader?.split(";", 1)[0];
    expect(setUp.status).toBe(204);
    expect(cookieHeader).toMatch(/^cheer_user_id=.*; Secure; HttpOnly; SameSite=lax/);
    expect(cheer.PUT(request("PUT", cookie)).headers.get("set-cookie")).toBeNull();
    expect(await (await cheer.GET(request("GET"))).json()).toMatchObject({ hasIdentity: false, canCheer: false });
    expect(await (await cheer.GET(request("GET", cookie))).json()).toMatchObject({ hasIdentity: true, canCheer: true });

    const responses = await Promise.all([cheer.POST(request("POST", cookie)), cheer.POST(request("POST", cookie))]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(bodies.filter((body) => body.accepted)).toHaveLength(1);
    expect(bodies.every((body) => body.totalCount === 1 && !body.canCheer)).toBe(true);
    expect(await (await cheer.GET(request("GET", cookie))).json()).toMatchObject({ totalCount: 1, canCheer: false });
  });

  it("keeps existing identifiers and starts a new chance at midnight in Japan", async () => {
    vi.setSystemTime(new Date("2026-12-04T14:59:59Z"));
    const oldId = "existing-cheer-user-id";
    const cookie = `cheer_user_id=${oldId}`;
    await database.query("INSERT INTO cheer_clicks (user_hash, cheer_date) VALUES ($1, $2)", [
      createHash("sha256").update(oldId).digest("hex"), "2026-12-04",
    ]);
    expect(await (await cheer.GET(request("GET", cookie))).json()).toMatchObject({
      hasIdentity: true, totalCount: 1, canCheer: false, today: "2026-12-04", refreshAfterMs: 1000,
    });
    expect(await (await cheer.POST(request("POST", cookie))).json()).toMatchObject({ accepted: false, totalCount: 1 });

    vi.setSystemTime(new Date("2026-12-04T15:00:00Z"));
    expect(await (await cheer.GET(request("GET", cookie))).json()).toMatchObject({
      hasIdentity: true, totalCount: 1, canCheer: true, today: "2026-12-05", refreshAfterMs: 86400000,
    });
    expect(await (await cheer.POST(request("POST", cookie))).json()).toMatchObject({ accepted: true, totalCount: 2 });
  });

  it("lets two anonymous browsers each cheer once on the same date and network", async () => {
    const cookies = [cheer.PUT(request("PUT")), cheer.PUT(request("PUT"))]
      .map((response) => response.headers.get("set-cookie")?.split(";", 1)[0]);
    expect(cookies[0]).toBeDefined();
    expect(cookies[1]).toBeDefined();
    expect(cookies[0]).not.toBe(cookies[1]);
    for (const cookie of cookies) {
      expect(await (await cheer.POST(request("POST", cookie))).json()).toMatchObject({ accepted: true });
      expect(await (await cheer.POST(request("POST", cookie))).json()).toMatchObject({ accepted: false });
    }
    expect((await database.query("SELECT count(*)::int AS count FROM cheer_clicks")).rows).toEqual([{ count: 2 }]);
  });
});
