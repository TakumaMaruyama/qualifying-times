# 第9回日本社会人選手権の標準記録

2026年度第9回はパーソルアクアパーク宮崎で10月31日・11月1日に開催されました。10月30日は公式練習日です。2026年12月4日に本番の2026年度全国大会一覧、全73水路区分・判定用7,444件の書き出し、Gitの履歴を確認し、この大会の登録がないことを確認しました。[日本水泳連盟の大会情報](https://aquatics.or.jp/tournament/57942/)

## 公式資料の照合

9月18日訂正の大会要項2ページをPDFのセル境界で抽出し、拡大表示で見出しと行の対応を読み取りました。別に取得した連盟の公式標準記録HTMLから男女・種目・値を抽出し、全32件が一致することを確認しました。男子400m個人メドレーは旧値 `4:45.15` から `4:46.15` へ訂正されています。大会ページの9月18日告知、要項の訂正箇所、公式標準記録HTMLの3か所で訂正値を確認しました。10月18日付二次要項にも標準の再訂正はありません。[9月18日訂正要項](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-21_%E6%97%A5%E6%9C%AC%E7%A4%BE%E4%BC%9A%E4%BA%BA%E9%81%B8%E6%89%8B%E6%A8%A9%E6%B0%B4%E6%B3%B3%E7%AB%B6%E6%8A%80%E5%A4%A7%E4%BC%9A_260918.pdf)・[公式標準記録](https://aquatics.or.jp/swim/japan_record/2026/09/)・[訂正告知の掲載ページ](https://aquatics.or.jp/tournament/57942/)・[二次要項](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/%E7%A4%BE%E4%BC%9A%E4%BA%BA%E9%81%B8%E6%89%8B%E6%A8%A92026_%E4%BA%8C%E6%AC%A1%E8%A6%81%E9%A0%85.pdf)

| 原本 | SHA-256 |
| --- | --- |
| 9月18日訂正要項 PDF | `77a1d8489f6269ff23e91e0d39f4bf191538f7a17dcaaa7060d1c962b2efc349` |
| 公式標準記録 HTML | `98407c25cb3392734a9ec1703fe11b7e9e3b9f8c8c69a5df1e3efdfac5a3a8be` |
| 訂正告知を掲載した大会ページ HTML | `820bee9d63c6b0c208c94fcf2f6c53ac7f13e407c5fae969fa4f75c148f03933` |
| 10月18日付二次要項 PDF | `8ad15ecd38b99528bded812e8f5d622132c2bf140fab8ee65e88a0cc4f689124` |

要項1ページの申込規定では短水路・長水路ともに同じ標準表と同タイムを認めています。登録は男女各16件、共通水路 `ANY` の1区分です。選手と所属団体の2026年度登録、競技者登録区分「5：一般」、2025年4月1日以降の対象大会の記録が条件です。途中正式時間も認められ、国内記録を持たない海外在住選手が現地記録を使うには事前の申請と確認を要します。18歳未満に親権者同意書を求める規定があり、標準表には最低年齢・学年や年齢別タイムの指定がありません。

女子800m自由形・男子1500m自由形は、該当する性別の400m自由形の標準を突破した場合も出場できます。代替資格は参加条件として記録し、800m・1500mの掲載タイムを保持します。リレーはフリー・メドレーとも標準タイム欄が空欄相当のため、数値行を作成しません。女子は1人以上、男子は2人以上の申込選手がいる団体は、該当する性別の各リレーに1チームを申し込めます。

## 単独リリース

原本を `.local/standards-source-archive/` に `<SHA-256>.<拡張子>` の名前で保存し、この大会だけを含む[カタログ](../data/expansion/national-social-2026.json)を既存の拡張手順に渡します。

```sh
node scripts/test-national-social-2026.mjs
node scripts/prepare-standards-expansion.mjs --verify --original-dir .local/standards-source-archive data/expansion/national-social-2026.json > social-2026-verify.sql
node scripts/prepare-standards-expansion.mjs --apply --original-dir .local/standards-source-archive data/expansion/national-social-2026.json > social-2026-apply.sql
```

この例ではDBに要項PDFの原本バイトを保存します。出典のURLとハッシュのみをDBに保存する場合は、生成する2コマンドの両方に `--reference-only` を付け、同じ方式の適用・検証SQLを組み合わせます。

本番で検証SQLを実行し、対象が2026年度の全国1大会のみで `status = 'ready'`、`expected_rows = 32` になってから適用SQLの1文を実行します。同じ検証SQLで `status = 'verified'`、`row_count = 32`、`expected_rows = 32` を確認します。別の登録がある場合は追加を停止します。取り消す場合は、発行された大会版の公開版を管理画面で取り下げます。今回の版と操作履歴は保持されます。
