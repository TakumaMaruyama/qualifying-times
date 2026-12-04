import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fromDrizzle = (file) => readFileSync(new URL(`../drizzle/${file}`, import.meta.url), "utf8");
const journal = JSON.parse(fromDrizzle("meta/_journal.json")).entries;
const legacy = JSON.parse(fromDrizzle("meta/0006_snapshot.json"));
const migrations = journal.filter(({ idx }) => idx <= 11).map(({ idx, tag, when }) => {
  const sql = fromDrizzle(`${tag}.sql`);
  return { idx, tag, when, sql, hash: createHash("sha256").update(sql).digest("hex") };
});
if (migrations.length !== 12 || migrations.some(({ idx }, i) => idx !== i)) {
  throw new Error("The 0000–0011 migration chain must be complete.");
}

const sha = /^[0-9a-f]{64}$/;
const literal = (value) => value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;
const json = (value) => `${literal(JSON.stringify(value))}::jsonb`;
const list = (values) => values.map(literal).join(", ");
const legacyNames = Object.values(legacy.tables).map(({ name }) => name);
const expectedColumns = Object.values(legacy.tables).flatMap(({ name, columns }) =>
  Object.values(columns).map((column) => ({
    table_name: name, column_name: column.name, not_null: column.notNull,
    data_type: column.typeSchema ? `${column.typeSchema}.${column.type}` : column.type,
    default_value: column.default ?? null,
  })));
const expectedKeys = Object.values(legacy.tables).flatMap(({ name, columns, indexes }) => [
  { table_name: name, primary_key: true, columns: Object.values(columns).filter((c) => c.primaryKey).map((c) => c.name) },
  ...Object.values(indexes).filter((index) => index.isUnique).map((index) => ({
    table_name: name, primary_key: false, columns: index.columns.map((column) => column.expression),
  })),
]);
const expectedEnums = Object.values(legacy.enums).map(({ name, values }) => ({ name, labels: values }));
const tracked = migrations.map(({ when, hash }) => ({ created_at: when.toString(), hash }));
const trackedJson = json(tracked);
const appObjects = [
  "standard_editions", "standard_revisions", "standard_revision_actions", "published_meets", "published_standards",
  "standard_monitor_alerts", "standard_monitor_bodies", "standard_monitor_checks", "standard_monitor_observations",
  "standard_monitor_runs", "standard_weekly_runs", "standard_weekly_sources",
];

const legacyTablesQuery = `
  SELECT c.oid, c.relname AS table_name, c.relrowsecurity OR c.relforcerowsecurity AS has_rls
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN (${list(legacyNames)})
`;

const oldRows = [
  ["meets", true],
  ["sources", false],
  ["standards", true],
];

function rowJson(table, updated) {
  // Keep fingerprints stable across clients using different connection time zones.
  const stamps = [`'created_at', ${table}.created_at AT TIME ZONE 'UTC'`];
  if (updated) stamps.push(`'updated_at', ${table}.updated_at AT TIME ZONE 'UTC'`);
  return `(to_jsonb(${table}) || jsonb_build_object(${stamps.join(", ")}))::text`;
}

const inventoryQuery = oldRows.map(([table, updated]) => `
  SELECT '${table}' AS table_name, count(*) AS count,
    encode(sha256(convert_to(COALESCE(string_agg(${rowJson("t", updated)}, chr(10) ORDER BY t.id), ''), 'UTF8')), 'hex') AS hash
  FROM public.${table} t`).join("\n  UNION ALL\n");

const journalRelation = "drizzle.__drizzle_migrations";
const readLedger = `SELECT COALESCE(jsonb_agg(jsonb_build_object('created_at', created_at::text, 'hash', hash)
    ORDER BY created_at, id), '[]'::jsonb)::text AS entries FROM ${journalRelation}`;
const existingLedger = `
  CASE WHEN to_regclass('${journalRelation}') IS NULL THEN '[]'::jsonb
    ELSE (xpath('/row/entries/text()', query_to_xml(${literal(readLedger)}, true, true, '')))[1]::text::jsonb
  END
`;

// Compare only the legacy application schema. Unrelated tables and their rows are outside the migration.
const diagnose = `
WITH legacy_tables AS (${legacyTablesQuery}),
expected_columns AS (
  SELECT * FROM jsonb_to_recordset(${json(expectedColumns)}) AS col(
    table_name text, column_name text, not_null boolean, data_type text, default_value text)
), actual_columns AS (
  SELECT t.table_name::text, a.attname::text AS column_name, a.attnotnull AS not_null,
    CASE WHEN n.nspname='public' THEN 'public.' || ty.typname ELSE format_type(a.atttypid,a.atttypmod) END AS data_type,
    pg_get_expr(d.adbin,d.adrelid) AS default_value
  FROM legacy_tables t JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid
  JOIN pg_catalog.pg_type ty ON ty.oid=a.atttypid
  JOIN pg_catalog.pg_namespace n ON n.oid=ty.typnamespace
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
  WHERE a.attnum>0 AND NOT a.attisdropped
), column_differences AS (
  (SELECT * FROM expected_columns EXCEPT SELECT * FROM actual_columns)
  UNION ALL (SELECT * FROM actual_columns EXCEPT SELECT * FROM expected_columns)
), expected_keys AS (
  SELECT * FROM jsonb_to_recordset(${json(expectedKeys)}) AS key(table_name text, primary_key boolean, columns text[])
), actual_keys AS (
  SELECT t.table_name::text, i.indisprimary AS primary_key,
    ARRAY(SELECT a.attname::text
      FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, position)
      JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.attnum
      WHERE k.position<=i.indnkeyatts ORDER BY k.position) AS columns
  FROM legacy_tables t JOIN pg_catalog.pg_index i ON i.indrelid=t.oid
  WHERE i.indisunique AND i.indisvalid AND i.indimmediate AND i.indpred IS NULL AND i.indexprs IS NULL
), missing_keys AS (
  SELECT * FROM expected_keys EXCEPT SELECT * FROM actual_keys
), actual_enums AS (
  SELECT ty.typname::text AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
  FROM pg_catalog.pg_type ty JOIN pg_catalog.pg_namespace n ON n.oid=ty.typnamespace
  JOIN pg_catalog.pg_enum e ON e.enumtypid=ty.oid WHERE n.nspname='public'
  GROUP BY ty.typname
), missing_enums AS (
  SELECT * FROM jsonb_to_recordset(${json(expectedEnums)}) AS enum(name text, labels text[])
  EXCEPT SELECT * FROM actual_enums
), foreign_keys AS (
  SELECT source_column.attname AS source_column, target.table_name AS target_table,
    target_column.attname AS target_column, f.confdeltype AS delete_action
  FROM pg_catalog.pg_constraint f JOIN legacy_tables target ON target.oid=f.confrelid
  JOIN pg_catalog.pg_attribute source_column ON source_column.attrelid=f.conrelid AND source_column.attnum=f.conkey[1]
  JOIN pg_catalog.pg_attribute target_column ON target_column.attrelid=f.confrelid AND target_column.attnum=f.confkey[1]
  WHERE f.conrelid='public.standards'::regclass AND f.contype='f' AND f.convalidated
    AND NOT f.condeferrable AND f.confupdtype='a' AND cardinality(f.conkey)=1 AND cardinality(f.confkey)=1
), inventory AS (${inventoryQuery}), recorded AS (
  SELECT to_regclass('${journalRelation}') IS NOT NULL AS exists_in_db, ${existingLedger} AS entries
), ledger AS (
  SELECT exists_in_db, entries, entries = COALESCE((
    SELECT jsonb_agg(item ORDER BY position) FROM jsonb_array_elements(${trackedJson}) WITH ORDINALITY j(item,position)
    WHERE position <= jsonb_array_length(entries)
  ), '[]'::jsonb) AS known_prefix FROM recorded
)
SELECT current_database() AS database_name,
  (SELECT count(*) FROM legacy_tables)=4 AND NOT EXISTS (SELECT 1 FROM legacy_tables WHERE has_rls)
    AND NOT EXISTS (SELECT 1 FROM column_differences) AND NOT EXISTS (SELECT 1 FROM missing_keys)
    AND NOT EXISTS (SELECT 1 FROM missing_enums)
    AND EXISTS (SELECT 1 FROM foreign_keys WHERE (source_column,target_table,target_column,delete_action)=('meet_id','meets','id','c'))
    AND EXISTS (SELECT 1 FROM foreign_keys WHERE (source_column,target_table,target_column,delete_action)=('source_id','sources','id','n'))
    AND NOT EXISTS (
      SELECT 1 FROM public.standards s LEFT JOIN public.meets m ON m.id=s.meet_id LEFT JOIN public.sources src ON src.id=s.source_id
      WHERE m.id IS NULL OR (s.source_id IS NOT NULL AND src.id IS NULL)
    ) AS legacy_shape_ok,
  (SELECT COALESCE(jsonb_agg(d), '[]'::jsonb) FROM column_differences d) AS column_differences,
  (SELECT COALESCE(jsonb_agg(k), '[]'::jsonb) FROM missing_keys k) AS missing_keys,
  (SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM missing_enums e) AS missing_enums,
  exists_in_db AS drizzle_journal_exists, jsonb_array_length(entries) AS drizzle_journal_rows,
  known_prefix AS drizzle_journal_matches,
  ARRAY(SELECT relname::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN (${list(appObjects)}) ORDER BY relname) AS versioned_objects,
  (SELECT jsonb_object_agg(table_name,count) FROM inventory)
    || jsonb_build_object('cheer_clicks',(SELECT count(*) FROM public.cheer_clicks)) AS row_counts,
  (SELECT encode(sha256(convert_to(string_agg(hash, chr(10) ORDER BY table_name), 'UTF8')), 'hex') FROM inventory) AS legacy_fingerprint
FROM ledger
`.trim();

const publicMeetColumns = "id, level, season, course, name, meet_date, meet_end_date, metadata_json, created_at";
const publicRecordColumns = "id, meet_id, gender, age_min, age_max, event_code, time_ms, source_id, created_at, updated_at";

const comparePublication = `
WITH meet_differences AS (
  (SELECT ${publicMeetColumns} FROM public.meets EXCEPT ALL SELECT ${publicMeetColumns} FROM public.published_meets)
  UNION ALL (SELECT ${publicMeetColumns} FROM public.published_meets EXCEPT ALL SELECT ${publicMeetColumns} FROM public.meets)
), standard_differences AS (
  (SELECT ${publicRecordColumns} FROM public.standards EXCEPT ALL SELECT ${publicRecordColumns} FROM public.published_standards)
  UNION ALL (SELECT ${publicRecordColumns} FROM public.published_standards EXCEPT ALL SELECT ${publicRecordColumns} FROM public.standards)
), missing_sources AS (
  SELECT DISTINCT m.revision_id, src.id FROM public.standards s
  JOIN public.sources src ON src.id=s.source_id JOIN public.published_meets m ON m.id=s.meet_id
  JOIN public.standard_revisions revision ON revision.id=m.revision_id
  WHERE NOT (EXISTS (SELECT 1 FROM jsonb_array_elements(revision.evidence) AS archived(item)
    WHERE archived.item @> jsonb_build_object('id', src.id, 'title', src.title, 'url', src.url)
      AND archived.item->'pages' IS NOT DISTINCT FROM COALESCE(src.pages_json, 'null'::jsonb)
      AND (archived.item->>'createdAt')::timestamptz=src.created_at)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.evidence) AS published(item)
      WHERE published.item @> jsonb_build_object('title', src.title, 'url', src.url)
        AND published.item->'pages' IS NOT DISTINCT FROM COALESCE(src.pages_json, 'null'::jsonb)))
)
SELECT (SELECT count(*) FROM meet_differences) AS meet_differences,
  (SELECT count(*) FROM standard_differences) AS standard_differences,
  (SELECT count(*) FROM missing_sources) AS source_differences
`.trim();

export function preflightSql() {
  return `-- Read-only legacy shape, migration history and live data fingerprint.
${diagnose};\n`;
}

export function verifyUpgradeSql() {
  return `-- Read-only verification before activating the new app or accepting edits.
WITH state AS (${diagnose}), comparison AS (${comparePublication})
SELECT state.*, comparison.*, (
    legacy_shape_ok AND drizzle_journal_matches AND drizzle_journal_rows=12
    AND cardinality(versioned_objects)=${appObjects.length}
    AND meet_differences=0 AND standard_differences=0 AND source_differences=0
  ) AS ready_to_switch
FROM state CROSS JOIN comparison;\n`;
}

export function applyUpgradeSql(fingerprint) {
  if (!sha.test(fingerprint)) throw new Error("Supply the legacy_fingerprint from the read-only preflight.");
  const commands = migrations.slice(7).flatMap(({ idx, tag, sql }) => sql.split("--> statement-breakpoint")
    .map((statement, index) => ({ tag, statement, delimiter: `$standard_migration_${idx}_${index}$` })))
    .filter(({ statement }) => statement.trim());
  for (const { statement, delimiter } of commands) {
    if (statement.includes(delimiter) || statement.includes("$standard_upgrade$")) {
      throw new Error("A migration contains a reserved SQL delimiter.");
    }
  }
  const ledgerInsert = `
    INSERT INTO ${journalRelation} (hash,created_at)
    SELECT j.hash,j.created_at::bigint FROM jsonb_to_recordset(${trackedJson}) AS j(hash text,created_at text)
    WHERE NOT EXISTS (SELECT 1 FROM ${journalRelation} log WHERE log.created_at=j.created_at::bigint)
    ORDER BY j.created_at::bigint;
  `;
  return `-- Single atomic statement. Stop on errors. Do not remove the preflight fingerprint.
DO $standard_upgrade$
DECLARE
  before_state record;
  after_state record;
  comparison record;
BEGIN
  PERFORM set_config('search_path', 'public', true);
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtext('standard-editions-upgrade'));
  LOCK TABLE public.meets, public.standards, public.sources IN SHARE ROW EXCLUSIVE MODE;
  CREATE SCHEMA IF NOT EXISTS drizzle;
  CREATE TABLE IF NOT EXISTS ${journalRelation} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
  LOCK TABLE ${journalRelation} IN EXCLUSIVE MODE;
  SELECT * INTO before_state FROM (${diagnose}) preflight;
  IF NOT before_state.legacy_shape_ok OR NOT before_state.drizzle_journal_matches
    OR before_state.drizzle_journal_rows>7 OR cardinality(before_state.versioned_objects)>0 THEN
    RAISE EXCEPTION 'Legacy schema, Drizzle history or upgrade state does not match the 0006 baseline';
  END IF;
  IF before_state.legacy_fingerprint <> ${literal(fingerprint)} THEN
    RAISE EXCEPTION 'Legacy rows changed after the read-only preflight';
  END IF;

${commands.map(({ tag, statement, delimiter }) => `  -- ${tag}\n  EXECUTE ${delimiter}${statement}${delimiter};`).join("\n")}
  ${ledgerInsert}
  SELECT * INTO after_state FROM (${diagnose}) verification;
  SELECT * INTO comparison FROM (${comparePublication}) published;
  IF after_state.legacy_fingerprint <> before_state.legacy_fingerprint
    OR NOT after_state.drizzle_journal_matches OR after_state.drizzle_journal_rows<>12
    OR cardinality(after_state.versioned_objects)<>${appObjects.length}
    OR comparison.meet_differences<>0 OR comparison.standard_differences<>0 OR comparison.source_differences<>0 THEN
    RAISE EXCEPTION 'The migration did not preserve all legacy rows, published values, source proofs or the Drizzle history';
  END IF;
  RAISE NOTICE 'Standard revision upgrade verified: %', after_state.row_counts;
END $standard_upgrade$;\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, fingerprint] = process.argv.slice(2);
  if (mode === "--preflight") process.stdout.write(preflightSql());
  else if (mode === "--verify") process.stdout.write(verifyUpgradeSql());
  else if (mode === "--apply") process.stdout.write(applyUpgradeSql(fingerprint));
  else throw new Error("Use --preflight, --apply LEGACY_FINGERPRINT or --verify.");
}
