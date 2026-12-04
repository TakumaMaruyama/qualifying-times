# 標準記録の版管理とDB移行

## 公開候補と訂正

1. `/admin/import` で大会の年度、開催地区、会場、水路を照合します。開催回が判明している場合は metadata の `standardTerms.round` に記入します。同年度に別会場・別開催回がある場合は別の大会版として扱います。
2. 選んだ水路の公式表を全行入力してプレビューします。対象水路で新しい表から削除された条件は候補でも削除されます。同じ大会版に紐づいた他水路は引き継がれます。取得した原本を保管するにはファイルを添付します。ファイル未添付の場合は出典情報と取込用JSONが記録されます。
3. 公開候補を作り、`/admin/monitor` で対象、差分、原本、適用日を確認して公開します。適用開始日は日本時間で判定します。他の公開版に切り替わった場合は最新の版を起点に候補を作り直します。
4. 誤りが疑われる場合は、分かる範囲を保留します。他の条件のタイムは引き続き表示されます。対象条件が不明なら大会版全体を保留できます。追加した保留は既存の範囲に加わります。
5. 正しい版へ戻すには管理画面で公開済みの有効な版を選び、差し戻します。誤版を取り下げると再公開できなくなります。現在の公開版を取り下げた場合は最後に公開されていた有効な版へ戻り、有効な版がなければ保留になります。公開や差し戻しの後も保留範囲は維持されます。保留の解消を原本で確認してから別に解除を実行してください。

同タイムの可否、参加資格、派遣選考条件、参照資格級の年度、開催回を保存する場合は、公式資料の該当箇所を確認し、metadata の `standardTerms` に `tie`（`allowed`、`not_allowed`、`unknown`）、`eligibility`、`selection`、`qualificationYear`、`round`、`sourceUrl` を記入します。記録値は正の整数ミリ秒で保存し、新規・変更値は10ms単位です。元のDBにある値は移行時にそのまま保存します。

全国オープン・派遣・強化は `standardTerms.kind` で `open`、`selection`、`development` を指定できます。公式の適用期間は `eligibilityPeriod` の `start` と `end` に日付を入れます。両水路が対象と確認した共通表には `bothCourses: true` を指定します。在学・選手登録など画面の入力だけで判定できない条件がある場合は、`eligibility` に要件を記載し、`requiresEligibilityCheck: true` を指定します。学年範囲の `13` は高校卒業相当以上で、大学の在学・登録を意味しません。

標準記録や条件を手動で変えるときは、その候補に今回の公式資料URLまたは原本を添えて公開確認します。監視が原本を取得した日時、手動で資料を登録した日時、管理者が目視確認して公開した日時をそれぞれ記録します。移行時は、保管済みの公式カタログと大会・URL・全行の数値が一致した資料に限り、既存の照合日を日付の精度で引き継ぎます。

## 照合済み大会の一括追加

1. 最新のカタログと公式原本を照合します。各カタログの `source.sha256` と同じSHA-256を持つ原本を、`--original-dir` で指定する場所に保管します。名前が `<SHA-256>.pdf` などの原本を優先し、`source.originalPath` でも参照できます。2026年12月追加分はGit管理外の `.local/standards-source-archive/` を使います。
2. 公開前の使い捨てDBで下記の検証を実行します。データは版管理サービスの候補作成・公開処理を通し、原本のハッシュが一致した場合だけSQLを生成します。`--reference-only` を付けるとDBには公式URL・ページ・原本SHA-256を保存し、原本バイトは指定フォルダで保管します。原本バイトもDBへ保存する場合は、両コマンドからこのオプションを外します。

   ```sh
   node scripts/test-standards-expansion.mjs
   node scripts/prepare-standards-expansion.mjs --apply --reference-only --original-dir .local/standards-source-archive data/expansion/national.json data/expansion/regional.json data/expansion/regional-archive.json > /tmp/standards-expansion-apply.sql
   node scripts/prepare-standards-expansion.mjs --verify --reference-only --original-dir .local/standards-source-archive data/expansion/national.json data/expansion/regional.json data/expansion/regional-archive.json > /tmp/standards-expansion-verify.sql
   ```

3. 公開するアプリに表示・条件の変更を適用後、本番DBで `verify.sql` を実行します。全件が `ready` または `verified` の場合に `apply.sql` のDO文を全文まとめて適用します。同年度・地区・名称に別の版が存在すると全件の追加が取り消されます。同じ版の再適用は操作履歴を照合して省略します。
4. 同じ `verify.sql` を再実行し、全件の `verified` を確認します。検証には全タイム・適用範囲・水路・資格条件・出典が含まれます。`collision` は既存の版、`current_changed` は公開後に保留や訂正を受けた版、`different` は検証値との差分です。
5. 新規公開後に誤りが判明した場合は、管理画面から該当版を取下げます。原本・版・操作履歴を保持し、他大会を操作せずにタイムを非表示にできます。

### 西日本年齢別の個別訂正

2026年度の公開版を `{ edition, revision }` として本番から読み取り、照合済みの `regional-correction-western.json` と原本を `scripts/prepare-western-age-correction.mjs` に渡します。 `--apply` と `--verify` の後に、現行版のJSON、訂正カタログ、原本ディレクトリを指定します。この訂正は現在の版番号・公開版・保留に完全一致する場合だけ公開し、旧版と操作履歴を保持します。適用後は `preserved_rows`、`published_rows` がともに204、`original_preserved`、`hold_preserved`、`correction_audited`、`published_verified` がすべて `true` と確認します。訂正前に戻す場合は、管理画面で旧版への差し戻しを実行します。

## 既存DBの移行

1. Replitで本番DBを選択し、PITRの有効期間と復元先を確認します。切替直前の復旧時刻を控え、管理画面の書き込みと監視を停止します。新しいコードは先にビルドできます。
2. 次のコマンドはSQLを生成します。最初のファイルをReplitの本番SQLコンソールで実行すると、既存テーブルの構造、Drizzle台帳の有無・行数・ハッシュ一致、大会・標準・出典・応援の件数、移行対象データの `legacy_fingerprint` が返ります。

   ```sh
   node scripts/prepare-standard-upgrade.mjs --preflight > /tmp/standards-preflight.sql
   node scripts/prepare-standard-upgrade.mjs --verify > /tmp/standards-verify.sql
   ```

3. `legacy_shape_ok` と `drizzle_journal_matches` がともに `true`、`versioned_objects` が空で、件数が実際の本番データと一致することを確認します。台帳が空でスキーマだけ作成済みの場合も、この確認後に適用できます。台帳が空の既存DBに通常の `db:migrate` を実行すると0000から始まるため、この手順の専用SQLを使います。

   ```sh
   node scripts/prepare-standard-upgrade.mjs --apply '<legacy_fingerprintの64桁をここに入力>' > /tmp/standards-upgrade.sql
   ```

4. 権限を得た本番SQLコンソールで生成した `standards-upgrade.sql` を全文まとめて実行します。単一SQL文の中で既存の大会・標準・出典をロックし、事前診断の指紋と一致することを再確認します。その上で0007〜0011を適用し、旧行と新しい公開行の大会情報・全標準タイム・出典、およびDrizzle台帳を照合します。エラーや不一致があればこのSQL文の変更はすべて戻ります。応援・その他の独立テーブルには書き込みません。
5. アプリの切替と管理操作を始める前に `standards-verify.sql` を実行し、`ready_to_switch=true`、Drizzle台帳12行、差分3項目がすべて0、旧データの指紋の一致を確認します。旧アプリの検索が維持されていることを確認してから新しいアプリに切り替え、検索と管理画面を確認します。管理書き込みはその後に再開します。週次監視は別の有効化手順に従います。既存DBへの `db:seed` は不要です。
6. 適用前のSQLエラーは、原因を解消して再診断します。移行の取り消しが必要な場合は、PITRで切替前時刻を別DBへ復元して確認し、接続先の切替を判断します。元のDBを時点復元すると復旧時刻以降の応援やその他の更新にも影響します。新しい版の公開開始後に旧アプリだけへ戻すと旧データが表示されるため、検索と書き込みを止めて復旧先を判断します。

使い捨てDBで同じSQLの一括適用、公開行比較、検証失敗時のトランザクション復旧を再現するには `node scripts/test-standard-upgrade.mjs` を実行します。空の新規DBを作る場合は通常の `npm run db:migrate` と `npm run db:seed` を使います。

`scripts/generate-current-standards-sql.mjs` は移行前スキーマ用の履歴ツールです。移行後は生成SQLや旧seedから公開データへ書き込めません。

## 監視

管理画面の監視一覧から発見、取得、照合、公開候補を確認できます。対象設定とコマンドは[公式標準記録の監視手順](./standards-monitor.md)を参照してください。

### 週次監視のDB移行

既存の版・監視マイグレーションに続けて `0011_standards_weekly.sql` を適用します。週次実行と資料ごとの受理・照合結果を新規テーブルへ追加します。既存の公開版や監視履歴を更新するデータ移行はありません。

週次の報告は受理時点で「未照合」です。直前の処理で照合した同じ資料ハッシュのみ再取得を省略します。変更・取得失敗・取得結果の不一致から復帰した資料と、初回の観察で要確認の差分が見つかった資料は、次の本番処理でサーバーが登録済みの公式URLを再取得して比較します。失敗した資料は同日に一度再試行できます。

本番の実行週は認証済みの実行元で確認した元の作成時刻から割り当てます。再実行しても実行週は維持されます。前週以前の実行は今週に計上できません。照合時に使用した本番の原本は監視履歴から参照できます。

GitHub Actions の報告APIは手動試行専用です。試行は本番と別履歴で、Dot/Codex側の本番接続は運用方法を確定してから設定します。監視の既定は観察限定で、照合結果を記録し、公開版と保留状態を維持します。`STANDARDS_MONITOR_OBSERVE_ONLY=0` の明示設定で通常監視に切り替えられます。週次の本番初回はこの場合も観察限定です。自動公開には対象の別設定が必要です。管理者は観察限定でも確認した版を手動で公開できます。

アプリを移行前に戻す場合は、週次ジョブへの受け付けを停止してから旧版を起動します。週次テーブルと記録済みの履歴は保持できます。旧版の公開データへの復旧には引き続き上のDB移行手順を使います。検証コマンドは `node scripts/test-weekly-monitor.mjs` です。
