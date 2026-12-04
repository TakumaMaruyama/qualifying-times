# 標準記録検索アプリ

Next.js (App Router) + TypeScript + Tailwind + Drizzle + PostgreSQL で作成した、
全国大会・地区大会・県大会（現在の既存県データは鹿児島）の標準記録検索アプリです。
トップページには「頑張ろう」ボタンがあり、利用者ごとに1日1回まで押せて、全体累計を表示します。

大会名と種目・年齢別の標準記録を表示します。大会日時や会場などの開催情報は検索結果に表示しません。標準記録の短水路・長水路・共通の区別は残しています。
年度を指定しない検索では、大会名・レベル・プール長ごとに最新登録年度を使います。最新年度にない年齢・性別の記録を旧年度で補完しません。

## 標準記録の更新

- 検索はDBの公開版を参照します。年代・開催回・会場で大会版を区別し、訂正前の版、原本、差分、操作履歴を保持します。
- `/admin/import` で対象水路の全行をプレビューして公開候補を作成し、`/admin/monitor` で出典と差分を照合して公開します。登録地域・性別・年齢・学年・種目の条件ごとにタイムを登録できます。
- 誤りが疑われる条件は管理画面で保留できます。確認後には公開版へ復帰、別の正しい版へ差し戻し、または誤版を取り下げます。操作手順と既存DBの移行順序は[版管理・DB移行の手順](docs/standards-revisions.md)を参照してください。
- `data/standards/national-current.json` と `regional-current.json` は初期投入用です。[全国大会の出典](docs/national-standards-sources.md) / [九州・鹿児島の出典](docs/regional-standards-sources.md)
- `npm run db:seed` は空のDBにだけ初期版を登録します。`npm run build` でDBへの書き込みは発生しません。
- 公式資料の週次巡回はCodex／Dotが担当します。月曜09:00（日本時間）の開始予定と当日10:00の欠便判定、試験報告、例外通知は[週次監視の運用手順](docs/standards-monitor.md)を参照してください。

## 検証

```bash
npm run lint
npx tsc --noEmit
npm run test:data
npm run test:revisions
npm run test:search
npm run test:ui
node scripts/test-monitor-notifications.mjs
npm audit --omit=dev
```

データ同期・検索のテストは、実環境の `DATABASE_URL` を使わず、使い捨てのローカルPostgreSQL互換DB（PGlite）を使用します。検索テストはローカルの5100 / 55439番ポートを使います。
公式データ入りのローカル画面は `node scripts/test-search.mjs --preview` で確認できます。終了時にデータは破棄されます。
`node scripts/test-search.mjs --preview --production` は使い捨てDBにseedを適用した後、本番ビルドと起動を確認できます。

## 検索画面

- 初回は年齢を全選択して表示します。個別に変更でき、「全選択」ボタンでまとめて選び直せます。
- 次回は保存した条件で結果を直接表示します。結果画面では性別・年齢を変えるだけで更新します。
- 全国・地区・県を切り替え、大会を一段で開閉します。都道府県と学年を指定すると、その条件に該当する表を表示します。同じ大会の長水路・短水路・共通はカード内で選択します。
- 前回の地域・大会・水路を端末内に保存します。使えなくなった大会・水路は表示可能な先頭に戻ります。
- 表示の説明は折りたたんでいます。共有URLの条件を優先します。
- タイムの先頭のゼロだけを表示時に省略します。API・保存データの値は変えません。横長の表は種目列を固定して表の中でスクロールします。
- 通信失敗時は同じ条件で再試行できます。端末の保存機能が使えなくても検索できます。

## 技術スタック

- Next.js 16 (App Router)
- TypeScript
- Tailwind CSS
- PostgreSQL
- Drizzle ORM + drizzle-kit
- zod

## 必要な環境変数

`.env` を作成して以下を設定してください。

```env
DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DBNAME
ADMIN_PASSWORD=your_admin_password
```

## セットアップ

```bash
npm install
npm run db:generate
npm run db:migrate
npm run dev
```

## 主要ページ

- `/` 検索フォーム
- `/result` 検索結果表示
- `/admin/import` JSONのプレビュー、公開候補の作成、公開済み記録の閲覧
- `/admin/monitor` 監視結果、原本、版の差分、公開・保留・取下げ・差し戻し

## API

- `POST /api/search`
- `GET /api/cheer`
- `PUT /api/cheer`（初回の匿名Cookie設定）
- `POST /api/cheer`
- `POST /api/admin/login`
- `GET /api/admin/session`
- `POST /api/admin/preview`
- `POST /api/admin/import`
- `GET /api/admin/records`
- `GET /api/admin/records/:meetId`
- `POST /api/admin/records/:meetId`
- `PATCH /api/admin/records/:meetId/:recordId`
- `DELETE /api/admin/records/:meetId/:recordId`
- `POST /api/monitor/weekly` GitHub Actions OIDC で保護した週次報告用
- `GET /api/monitor/weekly/health` 独立した死活確認用の公開状態

### 管理APIリクエスト（preview/import）

```json
{
  "level": "national",
  "season": 2026,
  "course": "SCM",
  "meetName": "2026 県春季記録会",
  "venue": "会場名",
  "effectiveOn": "2026-04-01",
  "meetDate": "2026-05-03",
  "meetDateEnd": "2026-05-05",
  "meetMetadata": { "category": "県予選" },
  "jsonText": "{ ... }"
}
```

- `course` は `SCM` / `LCM` / `ANY`（短水路・長水路共通）
- `ANY` は水路別に区分されていない共通の標準記録です。出場資格の細則は公式要項に従います。
- `meetDate` は任意（`YYYY-MM-DD`）
- `meetDateEnd` は任意（`YYYY-MM-DD`、`meetDate` と同日またはそれ以降）
- `district` は地区大会の開催地区。既存の九州データも引き続き検索できます。
- `import` には直前のプレビューが返した `meet.editionId` と `meet.editionVersion` を、`expectedEditionId` と `expectedVersion` に指定します。

### 検索APIレスポンス（抜粋）

```json
{
  "targetAges": [11, 12, 13],
  "season": 2026,
  "course": "SCM",
  "gender": "M",
  "results": {
    "national": [
      {
        "meet_id": "uuid",
        "meet_name": "全国大会A",
        "meet_season": 2026,
        "meet_course": "SCM",
        "items": [{ "event_code": "FR_50", "age": 11, "time": "00:29.80" }]
      }
    ],
    "kyushu": [],
    "kagoshima": []
  }
}
```

## 管理画面の入力JSON形式

```json
{
  "source": {
    "title": "string",
    "url": "string | null",
    "pages": [1, 2, 3]
  },
  "rows": [
    {
      "gender": "M",
      "age_min": 11,
      "age_max": 12,
      "event_code": "FR_50",
      "time": "29.80"
    }
  ]
}
```

- `event_code` は `/^((FR|BK|BR|FL|IM)_\d{2,4}|(FRR|MRR)_\dX\d{2,4})$/`
- `time` は `59.87`, `1:02.34`, `00:29.80`, `10:12.34` を許容
- `region` は任意。共通は `null`、登録都道府県はJISコード、県内外は `22-in` / `22-out` の形式を使います。複数県からなる地区の内外は `district:chugoku` / `district:chugoku-out` のように指定できます。
- `grade_min` と `grade_max` は任意（小1を1、高3を12、高校卒業相当以上を13とした範囲）。指定する場合は両方を入力します。
- 不正な行があれば候補の作成を止めます。対象水路のJSONにない行は候補に含まれません。

## DB構成（概要）

- `standard_editions` が大会版と現在の公開・保留状態を管理します。`standard_revisions` が各版の全標準、条件、原本、差分を保存し、`standard_revision_actions` に操作を記録します。
- `published_meets` と `published_standards` が公開参照を提供します。保留に該当するタイムは `NULL` を返します。
- 旧 `meets`・`standards`・`sources` は移行前データを元のIDのまま保持します。旧ツールからの書き込みはDBで拒否します。

## サンプルJSON

```json
{
  "source": {"title":"sample","url":null,"pages":null},
  "rows":[
    {"gender":"M","age_min":11,"age_max":12,"event_code":"FR_50","time":"29.80"},
    {"gender":"M","age_min":11,"age_max":12,"event_code":"FR_100","time":"1:05.20"},
    {"gender":"F","age_min":13,"age_max":14,"event_code":"IM_200","time":"2:28.50"},
    {"gender":"M","age_min":13,"age_max":14,"event_code":"FRR_4X100","time":"4:12.34"}
  ]
}
```

## Replit Deploy

1. Replit Secrets に `DATABASE_URL` と `ADMIN_PASSWORD` を設定
2. [版管理・DB移行の手順](docs/standards-revisions.md#既存dbの移行)に沿ってマイグレーションを適用。初回の空DBには `npm run db:seed` を実行
3. [WebとPDF依存関係のビルド](docs/standards-monitor.md#webとpdf依存関係のビルド)に沿って、公開Webに監視用PDFの依存関係を含める
4. [既存データを維持する週次監視の切替手順](docs/standards-monitor.md#既存データを維持して切り替える)に沿ってCodex／Dotのクラウド巡回と欠便通知を試験する
