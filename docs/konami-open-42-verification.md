# 第42回コナミオープンの公式標準と原本掲載値

第42回は2026年度の大会版です。競技日は2027年2月20日・21日、会場は東京アクアティクスセンターです。2月19日は公式練習日です。1ページの競技方法・種目と、4ページの参加資格を確認しました。参加年齢は大会第1日の満年齢、対象記録は2026年2月16日以降の公式・公認競技会の記録です。2026年度の日水連登録を要します。該当区分の競技種目にない種目は、上位区分の標準を突破した場合に予選のみオープン参加できます。3ページの標準表で17〜18歳の行は高校生と指定されています。リレーには参加標準記録がありません。[第42回大会要項](https://www.konamiopen.jp/2027/file/information_1st.pdf)

3ページの画像表を、Popplerの210 DPI出力で全見出し・表を含めて直接読み取り、PDFiumの4.5倍出力で該当行を拡大して別に転記した結果と照合しました。元資料のSHA-256は `eb53407e9004e8b112ec6419e46a1730dc3a0550aa8b25565f13c7786f4f7524` です。

| 水路 | 既存の判定用標準 | CS | 主催者確認が必要な原本掲載値 | 表示対象の合計 |
| --- | ---: | ---: | ---: | ---: |
| 短水路 | 185 | 32 | 1 | 218 |
| 長水路 | 185 | 32 | 1 | 218 |
| 合計 | 370 | 64 | 2 | 436 |

- CSは原本の「チャンピオンシップ」です。3ページには水路ごとに男女各16種目分あり、1ページの種目表と一致します。男子1500m・女子800m自由形をそれぞれ含みます。対象年齢の記載がないため、年齢判定には使いません。
- 短水路・女子11歳以下・100m背泳ぎは、原本掲載値が `1:01.98` です。
- 長水路・女子15〜16歳・200m平泳ぎは、原本掲載値が `3:34.60` です。
- 上記2件は同表の周辺の水路・年齢区分の値を参照しても訂正値を確定できないため、原本の値に要確認の注記を添え、判定用の標準記録に含めません。

## 版の切替と確認

更新は同じ大会版への手動公開です。`member.metadata.officialClasses` に掲載値の性別、種目、適用範囲、区分、値、原本の注記を記録します。CSの年齢範囲は保存時の検索条件で対象年齢未記載を表します。アプリは公開版の公式標準表に表示し、対象範囲に保留があれば保留を優先します。変更候補の公開には新規登録した公式資料が必要で、監視からの自動公開はこの資料区分がある大会版では行いません。

1. `node scripts/prepare-konami-reference-update.mjs --preflight > konami-preflight.sql` で作成したSQLを本番で実行し、1件の結果全体を `konami-current.json` に書き出します。原本PDFは `.local/standards-source-archive/` に `<SHA-256>.pdf` で保存します。既存の参加条件と原本参照が照合済みの状態と一致した場合は、書き出した結果から適用・検証のSQLを作り、隔離DBで確認します。

   ```sh
   node scripts/prepare-konami-reference-update.mjs --prepare konami-current.json .local/standards-source-archive > konami-plan.json
   node scripts/prepare-konami-reference-update.mjs --verify konami-plan.json > konami-verify.sql
   node scripts/prepare-konami-reference-update.mjs --apply konami-plan.json > konami-apply.sql
   node scripts/test-konami-reference-update.mjs .local/standards-source-archive konami-current.json konami-plan.json
   ```

2. 公式標準表に対応するアプリをリリースし、同じ計画から生成した `konami-verify.sql` を本番で実行します。`status = 'ready'` を確認し、`konami-apply.sql` を1文として実行します。版や保留に変化がある場合は停止し、再度書き出して確認します。
3. 同じ検証SQLを再実行し、`status = 'verified'`、`preserved_rows = 370`、`championship_references = 64`、`printed_references = 2` を確認します。旧版・行ID・タイム・原本参照・保留・操作履歴まで照合します。
4. 適用後に旧版へ戻す場合は、管理画面で `original_revision_id` の版への差し戻しを実行します。旧版と今回の版、公開と差し戻しの履歴が残ります。
