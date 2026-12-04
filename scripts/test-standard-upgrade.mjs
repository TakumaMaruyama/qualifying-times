import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { applyUpgradeSql, preflightSql, verifyUpgradeSql } from "./prepare-standard-upgrade.mjs";

const source = (file) => readFileSync(new URL(`../drizzle/${file}`, import.meta.url), "utf8");
const journal = JSON.parse(source("meta/_journal.json")).entries;
const db = await PGlite.create();

async function read(query) {
  return (await db.query(query)).rows[0];
}

async function readonly(query) {
  await db.exec("BEGIN TRANSACTION READ ONLY;");
  try {
    return await read(query);
  } finally {
    await db.exec("ROLLBACK;");
  }
}

try {
  for (const { tag } of journal.slice(0, 7)) await db.exec(source(`${tag}.sql`));
  await db.exec(source("seed.sql"));
  await db.exec(`
    CREATE SCHEMA drizzle;
    CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
    INSERT INTO public.cheer_clicks (user_hash,cheer_date) VALUES ('untouched','2026-12-04');
    CREATE TABLE public.event_likes (marker text);
    INSERT INTO public.event_likes VALUES ('also untouched');
    CREATE TABLE public.meet_likes (marker text);
    INSERT INTO public.meet_likes VALUES ('still untouched');
  `);

  const original = await readonly(preflightSql());
  assert.equal(original.legacy_shape_ok, true, JSON.stringify(original));
  assert.equal(original.drizzle_journal_exists, true);
  assert.equal(original.drizzle_journal_rows, 0);
  assert.equal(original.drizzle_journal_matches, true);
  assert.ok(original.row_counts.standards > 1000, "Exercise the full sample database");
  assert.deepEqual(original.versioned_objects, []);

  await db.exec("BEGIN;");
  await db.exec(applyUpgradeSql(original.legacy_fingerprint));
  assert.equal((await read(verifyUpgradeSql())).ready_to_switch, true);
  await db.exec("ROLLBACK;");
  assert.deepEqual(await readonly(preflightSql()), original, "Dry run does not leave schema or journal changes");

  await db.exec("BEGIN;");
  for (const { when, tag } of journal.slice(0, 7)) {
    await db.query("INSERT INTO drizzle.__drizzle_migrations (hash,created_at) VALUES ($1,$2)",
      [createHash("sha256").update(source(`${tag}.sql`)).digest("hex"), when]);
  }
  assert.equal((await read(preflightSql())).drizzle_journal_rows, 7);
  await db.exec(applyUpgradeSql(original.legacy_fingerprint));
  assert.equal((await read(verifyUpgradeSql())).drizzle_journal_rows, 12);
  await db.exec("ROLLBACK;");

  await assert.rejects(() => db.exec(applyUpgradeSql("0".repeat(64))), /changed after the read-only preflight/);
  assert.deepEqual(await readonly(preflightSql()), original);
  await db.exec("INSERT INTO drizzle.__drizzle_migrations (hash,created_at) VALUES ('unexpected',1)");
  assert.equal((await readonly(preflightSql())).drizzle_journal_matches, false);
  await assert.rejects(() => db.exec(applyUpgradeSql(original.legacy_fingerprint)), /does not match the 0006 baseline/);
  await db.exec("DELETE FROM drizzle.__drizzle_migrations");

  const badCopy = applyUpgradeSql(original.legacy_fingerprint).replace(
    "  SELECT * INTO after_state",
    "  UPDATE public.standard_revisions SET records='[]'::jsonb;\n  SELECT * INTO after_state",
  );
  await assert.rejects(() => db.exec(badCopy), /did not preserve all legacy rows/);
  assert.deepEqual(await readonly(preflightSql()), original, "Late public-data mismatch rolls back DDL, triggers and Drizzle entries");

  await db.exec(applyUpgradeSql(original.legacy_fingerprint));
  await db.exec("SET TIME ZONE 'Asia/Tokyo'");
  const verification = await readonly(verifyUpgradeSql());
  assert.equal(verification.ready_to_switch, true);
  assert.equal(verification.legacy_fingerprint, original.legacy_fingerprint);
  assert.equal(verification.drizzle_journal_rows, 12);
  assert.deepEqual(verification.row_counts, original.row_counts);
  assert.deepEqual((await db.query("SELECT hash,created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at")).rows,
    journal.map(({ when, tag }) => ({ hash: createHash("sha256").update(source(`${tag}.sql`)).digest("hex"), created_at: String(when) })));
  assert.equal((await read("SELECT marker FROM public.event_likes")).marker, "also untouched");
  assert.equal((await read("SELECT marker FROM public.meet_likes")).marker, "still untouched");
  assert.equal((await read("SELECT user_hash FROM public.cheer_clicks")).user_hash, "untouched");
  await assert.rejects(() => db.exec(applyUpgradeSql(original.legacy_fingerprint)), /does not match the 0006 baseline/);
  assert.deepEqual(await readonly(verifyUpgradeSql()), verification);

  console.log("Standard upgrade passed: production-like empty Drizzle journal, preflight read-only, 0007–0011 one statement, full published equivalence, rollback on late data mismatch, history and unrelated writes preserved.");
} finally {
  await db.close();
}
