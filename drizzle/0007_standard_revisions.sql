CREATE TABLE "standard_editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "standard_level" NOT NULL,
	"season" integer NOT NULL,
	"name" text NOT NULL,
	"venue" text,
	"district" text,
	"identity_key" text NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"active_revision_id" uuid,
	"display_revision_id" uuid,
	"held" boolean DEFAULT false NOT NULL,
	"hold_reason" text,
	"hold_scopes" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standard_editions_identity_key_unique" UNIQUE("identity_key")
);
--> statement-breakpoint
CREATE TABLE "standard_revision_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"edition_id" uuid NOT NULL,
	"old_revision_id" uuid,
	"new_revision_id" uuid,
	"target_revision_id" uuid,
	"version" integer NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text NOT NULL,
	"scopes" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "standard_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"edition_id" uuid NOT NULL,
	"base_version" integer NOT NULL,
	"base_revision_id" uuid,
	"status" text NOT NULL,
	"origin" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text NOT NULL,
	"effective_on" date,
	"members" jsonb NOT NULL,
	"records" jsonb NOT NULL,
	"evidence" jsonb NOT NULL,
	"public_evidence" jsonb NOT NULL,
	"changes" jsonb NOT NULL,
	"content_hash" text,
	"source_hashes" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standard_revisions_identity_and_edition" UNIQUE("id","edition_id"),
	CONSTRAINT "standard_revisions_status_check" CHECK ("standard_revisions"."status" IN ('candidate','published','withdrawn')),
	CONSTRAINT "standard_revisions_origin_check" CHECK ("standard_revisions"."origin" IN ('legacy','manual','monitor','bootstrap'))
);
--> statement-breakpoint
ALTER TABLE "standard_editions" ADD CONSTRAINT "standard_editions_active_revision_fk" FOREIGN KEY ("active_revision_id","id") REFERENCES "public"."standard_revisions"("id","edition_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_editions" ADD CONSTRAINT "standard_editions_display_revision_fk" FOREIGN KEY ("display_revision_id","id") REFERENCES "public"."standard_revisions"("id","edition_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_revision_actions" ADD CONSTRAINT "standard_revision_actions_edition_id_standard_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."standard_editions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_revision_actions" ADD CONSTRAINT "standard_revision_actions_old_revision_id_standard_revisions_id_fk" FOREIGN KEY ("old_revision_id") REFERENCES "public"."standard_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_revision_actions" ADD CONSTRAINT "standard_revision_actions_new_revision_id_standard_revisions_id_fk" FOREIGN KEY ("new_revision_id") REFERENCES "public"."standard_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_revision_actions" ADD CONSTRAINT "standard_revision_actions_target_revision_id_standard_revisions_id_fk" FOREIGN KEY ("target_revision_id") REFERENCES "public"."standard_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standard_revisions" ADD CONSTRAINT "standard_revisions_edition_id_standard_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."standard_editions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "standard_editions_lookup_idx" ON "standard_editions" USING btree ("level","season","name");--> statement-breakpoint
CREATE UNIQUE INDEX "standard_revision_actions_version_idx" ON "standard_revision_actions" USING btree ("edition_id","version");--> statement-breakpoint
CREATE INDEX "standard_revisions_edition_date_idx" ON "standard_revisions" USING btree ("edition_id","created_at");
--> statement-breakpoint
-- This is usable once for an existing database or for a fresh, staged seed.
CREATE FUNCTION bootstrap_standard_editions(
  source_meets regclass, source_standards regclass, source_sources regclass,
  revision_origin text
) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  captured integer;
  -- The published national/regional catalogs state a day, with no time of day.
  catalog jsonb := $catalog$[
    {"level":"national","season":2026,"course":"SCM","name":"日本選手権","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/2026%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9_260315-1.pdf","confirmed_on":"2026-09-09","row_hash":"b6093756b0a249a6d2cfa14bd84bd36afc87c9ee83b165f1cb5b8ef848ef90f0"},
    {"level":"national","season":2026,"course":"LCM","name":"日本選手権","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/2026%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9_260315-1.pdf","confirmed_on":"2026-09-09","row_hash":"dc40a25eb74cc6776b53291e01b59613c784947ed29f25e9af3d1ebbd5b78b5f"},
    {"level":"national","season":2026,"course":"SCM","name":"日本選手権（ジュニア特例枠）※高校生以下","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/2026%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9_260315-1.pdf","confirmed_on":"2026-09-09","row_hash":"18c99ff8bd9064b0dee84b4c1c3cf215b8e17940e636e74d35762bed978d369c"},
    {"level":"national","season":2026,"course":"LCM","name":"日本選手権（ジュニア特例枠）※高校生以下","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/2026%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9_260315-1.pdf","confirmed_on":"2026-09-09","row_hash":"ac4e2ace623a29a64eabb90a53aab1bb7ecc75d5971b0cf218bfc7aa1f410c55"},
    {"level":"national","season":2026,"course":"SCM","name":"ジャパンオープン","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-22_%E3%82%B8%E3%83%A3%E3%83%91%E3%83%B3%E3%82%AA%E3%83%BC%E3%83%97%E3%83%B32026_260709.pdf","confirmed_on":"2026-09-09","row_hash":"fce0cb56653fda40e94e0655aa02b321388f9a41d3edfb127a3863e4662e9b59"},
    {"level":"national","season":2026,"course":"LCM","name":"ジャパンオープン","url":"https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-22_%E3%82%B8%E3%83%A3%E3%83%91%E3%83%B3%E3%82%AA%E3%83%BC%E3%83%97%E3%83%B32026_260709.pdf","confirmed_on":"2026-09-09","row_hash":"ba2b4a26f83c7d8f8d7a49fac2f4db0c48b8f3b587982a43b701b5c19534e347"},
    {"level":"national","season":2026,"course":"SCM","name":"全国JOCジュニアオリンピックカップ夏季水泳競技大会","url":"https://aquatics.or.jp/swim/japan_record/2026/05/","confirmed_on":"2026-09-09","row_hash":"2d822a723f6c8d361c2596c64d11ec1c6656c275968c9e2319ec80ac3732ccd3"},
    {"level":"national","season":2026,"course":"LCM","name":"全国JOCジュニアオリンピックカップ夏季水泳競技大会","url":"https://aquatics.or.jp/swim/japan_record/2026/05/","confirmed_on":"2026-09-09","row_hash":"03c0174e8c08da707120624f3e838c455895d3a70cabbe909a372eaf952c0e2f"},
    {"level":"national","season":2025,"course":"SCM","name":"全国JOCジュニアオリンピックカップ春季水泳競技大会","url":"https://aquatics.or.jp/swim/japan_record/2025/11/","confirmed_on":"2026-09-09","row_hash":"3d4c6708a4c31fc6d392f98c48d1f91b98bcedd39dc94b9f712a4afe4715c6ac"},
    {"level":"national","season":2025,"course":"LCM","name":"全国JOCジュニアオリンピックカップ春季水泳競技大会","url":"https://aquatics.or.jp/swim/japan_record/2025/11/","confirmed_on":"2026-09-09","row_hash":"9f7d98b08f09cf462862cd9f276bba816a1d72db19fa85941c0d5aa9e1f31456"},
    {"level":"kyushu","season":2026,"course":"ANY","name":"西日本年齢別","url":"https://nagasaki-swim.jp/wp-content/uploads/2026/02/2026%E8%A5%BF%E6%97%A5%E6%9C%AC%E5%B9%B4%E9%BD%A2%E5%88%A5.pdf","confirmed_on":"2026-09-09","row_hash":"8be8e58bb8b4ff4ad9e5d20c9a461f145cac2bb4c6a98a47c398cf2e1f656e53"},
    {"level":"kyushu","season":2025,"course":"ANY","name":"九州カップ","url":"https://www.fukuoka-swim.com/wp-content/uploads/2025/12/%E3%80%90%E9%96%8B%E5%82%AC%E8%A6%81%E9%A0%85%E3%80%912025%E5%B9%B4%E5%BA%A6-%E7%AC%AC46%E5%9B%9E%E4%B9%9D%E5%B7%9E%E3%82%AB%E3%83%83%E3%83%97%E6%B0%B4%E6%B3%B3%E7%AB%B6%E6%8A%80%E5%A4%A7%E4%BC%9A%E5%AE%9F%E6%96%BD%E8%A6%81%E9%A0%85.pdf","confirmed_on":"2026-09-09","row_hash":"8be8e58bb8b4ff4ad9e5d20c9a461f145cac2bb4c6a98a47c398cf2e1f656e53"},
    {"level":"kagoshima","season":2026,"course":"ANY","name":"鹿児島県選手権（兼 全国JOCジュニアオリンピックカップ夏季予選）","url":"https://www.kagoshima-swim.com/new/wp-content/uploads/2026/05/20260704_001rev2.pdf","confirmed_on":"2026-09-09","row_hash":"6fc657909e152fb21235de9a5b97817be3aa076234fd6c433aee03938d07a5ba"},
    {"level":"kagoshima","season":2026,"course":"ANY","name":"桜島カップ","url":"https://www.kagoshima-swim.com/new/wp-content/uploads/2026/02/74f1be3404d04a86c64926d3661da4db.pdf","confirmed_on":"2026-09-09","row_hash":"cdc5ca7f2919f11401e5c473443328473f33a8c38afe7f6061d3d47bfe0874bc"},
    {"level":"kagoshima","season":2025,"course":"ANY","name":"鹿児島県短水路記録会","url":"https://www.kagoshima-swim.com/new/wp-content/uploads/2025/09/20251026_001.pdf","confirmed_on":"2026-09-09","row_hash":"094701fe5da2e5cc111fe980898693c74cf0b4c7ace32f5c5b0747faa8d59704"}
  ]$catalog$::jsonb;
BEGIN
  IF revision_origin NOT IN ('legacy', 'bootstrap') THEN
    RAISE EXCEPTION 'Invalid bootstrap origin';
  END IF;
  LOCK TABLE standard_editions IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM standard_editions) THEN
    RETURN 0;
  END IF;
  EXECUTE format($capture$
    WITH editions_input AS (
      SELECT m.*,
        nullif(btrim(coalesce(m.metadata_json->>'venue', m.metadata_json->>'会場')), '') AS venue,
        CASE WHEN count(*) FILTER (WHERE st.id IS NOT NULL AND (src.url IS NULL OR src.url !~ '^https?://')) = 0
           AND count(DISTINCT (src.url, src.title)) = 1 AND min(src.url) IS NOT NULL
           THEN jsonb_build_array(min(src.url), min(src.title))::text END AS document_key
      FROM %1$s m
      LEFT JOIN %2$s st ON st.meet_id = m.id
      LEFT JOIN %3$s src ON src.id = st.source_id
      GROUP BY m.id
    ), keyed AS (
      SELECT *,
        jsonb_build_array(level, season, name, venue, meet_date, meet_end_date,
          metadata_json->'standardTerms'->>'round', coalesce(document_key, id::text))::text AS edition_key
      FROM editions_input
    ), created AS (
      INSERT INTO standard_editions (level, season, name, venue, identity_key, version, updated_at)
      SELECT level, season, name, venue, edition_key, 1, max(updated_at)
      FROM keyed
      GROUP BY level, season, name, venue, edition_key
      RETURNING *
    ), member_proofs AS (
      SELECT k.id AS meet_id, proof.url, proof.confirmed_on
      FROM keyed k
      JOIN jsonb_to_recordset($2) AS proof(level text, season int, course text, name text,
        url text, confirmed_on date, row_hash text)
        ON (k.level::text, k.season, k.course::text, k.name) = (proof.level, proof.season, proof.course, proof.name)
      JOIN %2$s st ON st.meet_id = k.id
      LEFT JOIN %3$s src ON src.id = st.source_id
      GROUP BY k.id, proof.url, proof.confirmed_on, proof.row_hash
      HAVING bool_and(src.url IS NOT DISTINCT FROM proof.url)
        AND encode(sha256(convert_to(string_agg(
          concat_ws('|', st.gender, st.age_min, st.age_max, st.event_code, st.time_ms), chr(10)
          ORDER BY st.gender::text COLLATE "C", st.age_min, st.age_max, st.event_code COLLATE "C"
        ), 'UTF8')), 'hex') = proof.row_hash
    ), source_confirmations AS (
      SELECT k.edition_key, src.url,
        CASE WHEN bool_and(proof.confirmed_on IS NOT NULL) THEN min(proof.confirmed_on) END AS confirmed_on
      FROM keyed k JOIN %2$s st ON st.meet_id = k.id JOIN %3$s src ON src.id = st.source_id
      LEFT JOIN member_proofs proof ON proof.meet_id = k.id AND proof.url = src.url
      GROUP BY k.edition_key, src.url
    ), source_rows AS (
      SELECT DISTINCT k.edition_key, src.id, src.title, src.url, src.pages_json, src.created_at, proof.confirmed_on
      FROM keyed k JOIN %2$s st ON st.meet_id = k.id JOIN %3$s src ON src.id = st.source_id
      LEFT JOIN source_confirmations proof ON proof.edition_key = k.edition_key AND proof.url = src.url
    )
    INSERT INTO standard_revisions (
      edition_id, base_version, status, origin, actor, reason, members, records,
      evidence, public_evidence, changes, created_at
    )
    SELECT e.id, 0, 'published', $1, 'migration', 'Initial stored standards snapshot',
      (SELECT jsonb_agg(jsonb_build_object(
        'id', k.id, 'course', k.course, 'meetDate', k.meet_date,
        'meetEndDate', k.meet_end_date, 'metadata', k.metadata_json,
        'createdAt', k.created_at, 'updatedAt', k.updated_at
      ) ORDER BY k.course, k.id) FROM keyed k WHERE k.edition_key = e.identity_key),
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', st.id, 'meetId', st.meet_id, 'course', k.course, 'gender', st.gender,
        'ageMin', st.age_min, 'ageMax', st.age_max, 'gradeMin', NULL, 'gradeMax', NULL,
        'region', NULL, 'eventCode', st.event_code, 'timeMs', st.time_ms, 'sourceId', st.source_id,
        'createdAt', st.created_at, 'updatedAt', st.updated_at
      ) ORDER BY st.id) FROM keyed k JOIN %2$s st ON st.meet_id = k.id
         WHERE k.edition_key = e.identity_key), '[]'::jsonb),
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', src.id, 'title', src.title, 'url', src.url, 'pages', src.pages_json,
        'createdAt', src.created_at, 'observedAt', NULL, 'sha256', NULL,
        'kind', 'legacy_reference', 'confirmedOn', src.confirmed_on
      ) ORDER BY src.id) FROM source_rows src WHERE src.edition_key = e.identity_key), '[]'::jsonb),
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'title', src.title, 'url', src.url, 'pages', src.pages_json,
        'observedAt', NULL, 'sha256', NULL, 'kind', 'legacy_reference', 'confirmedOn', src.confirmed_on
      ) ORDER BY src.id) FROM source_rows src WHERE src.edition_key = e.identity_key), '[]'::jsonb),
      '{"added":[],"removed":[],"changed":[],"termsChanged":[]}'::jsonb, e.updated_at
    FROM created e
  $capture$, source_meets, source_standards, source_sources) USING revision_origin, catalog;
  GET DIAGNOSTICS captured = ROW_COUNT;

  UPDATE standard_editions e
    SET active_revision_id = r.id, display_revision_id = r.id
    FROM standard_revisions r WHERE r.edition_id = e.id;
  INSERT INTO standard_revision_actions (
    edition_id, new_revision_id, target_revision_id, version, action, actor, reason, created_at
  )
  SELECT e.id, e.active_revision_id, e.active_revision_id, e.version, 'bootstrap',
    'migration', 'Initial stored standards snapshot', e.updated_at
  FROM standard_editions e;
  RETURN captured;
END $$;
--> statement-breakpoint
-- Freeze the inputs during capture and retire the old unversioned write paths.
LOCK TABLE meets, standards, sources IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
SELECT bootstrap_standard_editions('meets', 'standards', 'sources', 'legacy');
--> statement-breakpoint
CREATE FUNCTION reject_unversioned_standards_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Direct edits to legacy standards are disabled. Use the standards revision service.'
    USING ERRCODE = '55000';
END $$;
--> statement-breakpoint
CREATE TRIGGER freeze_meets BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON meets
  FOR EACH STATEMENT EXECUTE FUNCTION reject_unversioned_standards_write();
--> statement-breakpoint
CREATE TRIGGER freeze_standards BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON standards
  FOR EACH STATEMENT EXECUTE FUNCTION reject_unversioned_standards_write();
--> statement-breakpoint
CREATE TRIGGER freeze_sources BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON sources
  FOR EACH STATEMENT EXECUTE FUNCTION reject_unversioned_standards_write();
--> statement-breakpoint
CREATE VIEW published_meets AS
SELECT member.id, e.level, e.season, member.course, e.name,
  member."meetDate" AS meet_date, member."meetEndDate" AS meet_end_date,
  member.metadata AS metadata_json, member."createdAt" AS created_at,
  e.updated_at, e.id AS edition_id, e.version AS edition_version, r.id AS revision_id,
  e.held, e.hold_reason, e.hold_scopes, r.public_evidence AS evidence, e.venue,
  r.effective_on, e.district,
  (SELECT min(m->'metadata'->'standardTerms'->>'round')
   FROM jsonb_array_elements(r.members) m) AS edition_round
FROM standard_editions e
JOIN standard_revisions r ON r.id = e.display_revision_id
CROSS JOIN LATERAL jsonb_to_recordset(r.members) AS member (
  id uuid, course course, "meetDate" date, "meetEndDate" date, metadata jsonb,
  "createdAt" timestamptz
);
--> statement-breakpoint
-- Held times are null at the database boundary. Rows remain available to
-- identify which conditions must be labelled for verification.
CREATE VIEW published_standards AS
SELECT row.id, row."meetId" AS meet_id, r.id AS revision_id, row.gender,
  row."ageMin" AS age_min, row."ageMax" AS age_max, row."gradeMin" AS grade_min,
  row."gradeMax" AS grade_max, row.region, row."eventCode" AS event_code,
  CASE WHEN e.active_revision_id IS NULL OR (e.held AND (
    e.hold_scopes IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset(e.hold_scopes) AS held (
        course course, gender gender, "eventCode" text, region text,
        "ageMin" int, "ageMax" int, "gradeMin" int, "gradeMax" int
      )
      WHERE (held.course = row.course OR held.course = 'ANY')
        AND held.gender = row.gender AND held."eventCode" = row."eventCode"
        AND row."ageMin" >= held."ageMin" AND row."ageMax" <= held."ageMax"
        AND (held."gradeMin" IS NULL OR (
          row."gradeMin" >= held."gradeMin" AND row."gradeMax" <= held."gradeMax"
        ))
        AND (held.region IS NULL OR held.region = row.region
          OR replace(held.region, 'kagoshima-', '46-') = replace(row.region, 'kagoshima-', '46-')
          OR (held.region ~ '^[0-9]{2}-in$' AND row.region = left(held.region, 2))
        )
    )
  )) THEN NULL ELSE row."timeMs" END AS time_ms,
  row."sourceId" AS source_id, row."createdAt" AS created_at, row."updatedAt" AS updated_at
FROM standard_editions e
JOIN standard_revisions r ON r.id = e.display_revision_id
CROSS JOIN LATERAL jsonb_to_recordset(r.records) AS row (
  id uuid, "meetId" uuid, course course, gender gender, "ageMin" int, "ageMax" int,
  "gradeMin" int, "gradeMax" int, region text, "eventCode" text, "timeMs" int,
  "sourceId" uuid, "createdAt" timestamptz, "updatedAt" timestamptz
);
