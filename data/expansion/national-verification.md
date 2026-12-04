# 全国大会・派遣・強化標準の照合記録

2026年12月4日に確認した。[national.json](national.json) は23版、33水路表、1,580行。`source.pages` はPDFで表示される1始まりのページ番号。採用PDFのSHA-256は各 `source.sha256` に保存し、取込前に原本バイトを再検証した。原本は公式URLで参照する。

| 収録対象 | 水路別行数 | 照合した公式資料 |
|---|---:|---|
| 2026 日本高等学校選手権 | 長32 | 日本水泳連盟の[標準表](https://aquatics.or.jp/swim/japan_record/2026/03/)と公式大会要項 p.6。p.3–5で高校の在籍・生年月日・地域大会での出場資格、長水路実績の特例を確認。 |
| 2026 全国中学校水泳競技大会 | 長30 | 日本水泳連盟の[現行標準表](https://aquatics.or.jp/swim/japan_record/2026/04/)と[主催者の8月改訂要項](https://swim.zenchuu.jp/cms/wp-content/uploads/2026/08/%E7%AC%AC%EF%BC%96%EF%BC%96%E5%9B%9E%E5%85%A8%E5%9B%BD%E4%B8%AD%E5%AD%A6%E6%A0%A1%E6%B0%B4%E6%B3%B3%E7%AB%B6%E6%8A%80%E5%A4%A7%E4%BC%9A%EF%BC%88%E5%BA%83%E5%B3%B6%E5%A4%A7%E4%BC%9A%EF%BC%89ver.2.pdf) p.4。p.3で長水路と都道府県予選会の条件を確認。 |
| 2026 日本学生選手権 | 短32、長32 | 日本水泳連盟の[標準表](https://aquatics.or.jp/swim/japan_record/2026/06/)と公式大会要項 p.2。 |
| 2026 第49回 春季JO | 短184、長184 | 日本水泳連盟の[標準表](https://aquatics.or.jp/swim/japan_record/2026/11/)、[加盟団体向け資料掲載ページ](https://aquatics.or.jp/tournament/57944/)の標準PDF、および11月22日改訂要項 p.3。 |
| 2026 第49回 夏季JO | 短180、長180 | 日本水泳連盟の[標準表](https://aquatics.or.jp/swim/japan_record/2026/05/)と[競泳大会ページ](https://aquatics.or.jp/tournament/57937/)の現行公式大会要項 p.2。既存2026年カタログとも全数一致。 |
| 2026 第102回 日本選手権とジュニア特例枠 | 短各32、長各32 | [3月15日承認の標準表](https://aquatics.or.jp/committee_news/58167/) p.1と[大会ページ](https://aquatics.or.jp/tournament/57945/)の6月17日付要項 p.2。既存2026年カタログとも全数一致。 |
| 2026 ジャパンオープン | 短32、長32 | 日本水泳連盟の[標準表](https://aquatics.or.jp/swim/japan_record/2026/10/)と[大会ページ](https://aquatics.or.jp/tournament/57943/)の7月9日付要項 p.2。既存2026年カタログとも全数一致。 |
| 2027 第103回 日本選手権とジュニア特例枠 | 短各32、長各32 | 12月3日公表の[大会要項](https://aquatics.or.jp/tournament/66319/) p.2で記録、p.1の申込規定(1)①②で登録条件を照合。申込時の2026年度競技者登録の完了、2027年度も登録する前提、所属団体の団体登録の完了を4表に記載。 |
| 2027 国際大会派遣標準（個人） | 長130 | [日本水泳連盟の派遣標準記録と選考方法](https://aquatics.or.jp/trial/66182/)の11月18日現在版。個人種目は派遣S、派遣Ⅰ、派遣Ⅱ、LAスタンダード(A)の4区分。有効期間は2027年4月8日〜2028年4月16日。 |
| 2026 インターナショナル・ナショナル強化標準 | 長276 | [日本水泳連盟の公式標準](https://aquatics.or.jp/committee_news/56717/) p.1。学年区分、大学生・Jr.エリートの要件、対象期間と長水路指定大会を確認。 |

## 差分と注記

- 全中女子100m背泳ぎは3月版PDFの `1:06.00` から、現行連盟HTMLと8月の大会要項の両方にある `1:06.20` を採用した。
- 春季JOの男子1500m自由形・長水路の15–16歳とCSは3資料にそれぞれ `16.11.27`・`15.59.55` とある。1/100秒表記に合わせ、分の区切りをコロンにした。夏季JOのCS `15.59.55` も同じ表記差で、連盟HTMLの `15:59.55` に一致した。夏季JOの13歳女子100m平泳ぎ・短水路は、HTMLの `1:12,22` とPDFの `1:12.22` で小数点だけが異なる。
- JOのCSを独立表示し、公式の18歳以下・2008年4月2日以降生まれの条件を記載した。長距離種目の年齢別申込標準、複数区分への申込制限、リレーの交代要員も大会要項に従った。
- 日本選手権公式要項のジュニア女子100m平泳ぎ・短水路は、2026年版が `1;08.48`、2027年版が `1;08.64`。分の区切りをコロンにした。2026年版の同セルは3月の公式標準PDFも `1:08.48`。
- 派遣リレーの表は選考競技会の個人決勝記録を合計する基準であり、リレーの実泳記録としては収載しなかった。ミックスの合計基準、個人種目に値のない50m三種目のLA基準も収載していない。世界ジュニア・アジア選手権等に未公表の詳細条件は公式更新待ち。
- 大学生の出場・強化条件を学年13に換算していない。高校生以下の特例は、下限学年が示されないため適用条件の文章に残した。大学生エリート、Jr.エリート、ナショナルの1〜3月の次学年扱いは強化標準の注記に残した。

学校大会のHTMLは parse5 で表を抽出し、pdfplumber のPDF座標抽出と比較した。春季JOは公式HTMLのDOM・マークアップの二系統と公式PDF二種、夏季JOは公式HTMLと現行大会要項で全セルを照合した。ジャパンオープンは既存のHTML監視用二系統と pypdf の参加条件指紋・記録照合を使用した。2027年日本選手権、派遣、強化は pdfplumber と PDFium で全数一致し、見出しと空欄を確認した。PGlite上の版管理取込で23版、33水路表、1,580行を照合した。

## 追加照合に使用した原本のSHA-256

採用したPDFはカタログに記録済み。以下は照合に使用した別資料。

| 公式資料 | SHA-256 |
|---|---|
| 高校選手権 連盟標準HTML | `520ff5d249537665c9ce923f1fe32e7d3d1b87b933b6b364c1f9461f948f1093` |
| 全中 連盟標準HTML | `32629cde6f1dc922183d6b01c7b088cf906c5047e03853813bc57f74985511e6` |
| 高校・全中 3月標準PDF | `0f1bab42dd98380cee151cad225f0ac5374fbd40925395cfabf96029ec380cea` |
| 学生選手権 連盟標準HTML | `9f53bc255745be5ac542123c2ae109189c5b05214a0e12cfd66c1388b396347a` |
| 春季JO 連盟標準HTML | `fffa7ce25f63c3d40679560fadfc675c5f353bf4d154ddf1cab54f1f8a40f0b6` |
| 春季JO 加盟団体向け標準PDF | `84a0e41d843484d7dafd0bc045b2daa07aefcb41463ac86f845a17741fdb9d1b` |
| 夏季JO 連盟標準HTML | `75634fa5cec098cb37887144b63e0f972fee8c7a4ff16ca5df7b9a7bbe3227d8` |
| 2026 日本選手権 3月標準PDF | `42228e2fffed6ce397460f0b3ebd192b87366a95fb043de2f684b6378277d899` |
| ジャパンオープン 連盟標準HTML | `9c0d1afec06c3078cd0d57619f633876e4a2d8965bfe62e897d69646eed15d98` |
| 2027 国際大会選手選考方法PDF | `d5daa75c15ea77e09c887199b606bac9ba1f4fc82237ea9d07be471e65da061c` |

## 本番取込対象と週次監視台帳

現行の監視IDと、今回の取込に使用した最新の公式資料。未登録または追記が必要な資料は台帳更新時に使用する。

| 本番取込対象 | `monitorSource` ID | 最新原本と台帳の対応 |
|---|---|---|
| 2026 インターハイ | `national-high-school-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-10-1_%E9%AB%98%E6%A0%A1%E7%B7%8F%E4%BD%93%E3%83%BB%E9%AB%98%E6%A0%A1%E9%81%B8%E6%89%8B%E6%A8%A9%EF%BC%88%E3%82%A4%E3%83%B3%E3%82%BF%E3%83%BC%E3%83%8F%E3%82%A4%EF%BC%89%EF%BC%88%E7%AB%B6%E6%B3%B3%EF%BC%89_260315.pdf) 標準HTML監視に大会要項 p.6 を追加する。 |
| 2026 全中 | `national-middle-school-2026` | [採用した公式PDF](https://swim.zenchuu.jp/cms/wp-content/uploads/2026/08/%E7%AC%AC%EF%BC%96%EF%BC%96%E5%9B%9E%E5%85%A8%E5%9B%BD%E4%B8%AD%E5%AD%A6%E6%A0%A1%E6%B0%B4%E6%B3%B3%E7%AB%B6%E6%8A%80%E5%A4%A7%E4%BC%9A%EF%BC%88%E5%BA%83%E5%B3%B6%E5%A4%A7%E4%BC%9A%EF%BC%89ver.2.pdf) 現行標準HTMLに加え、主催者の2026年8月改訂要項（広島大会 ver.2）p.4 を監視する。3月PDFと数値が異なる。 |
| 2026 インカレ | `national-university-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-15-1_%E6%97%A5%E6%9C%AC%E5%AD%A6%E7%94%9F%E9%81%B8%E6%89%8B%E6%A8%A9%EF%BC%88%E3%82%A4%E3%83%B3%E3%82%AB%E3%83%AC%EF%BC%89%EF%BC%88%E7%AB%B6%E6%B3%B3%EF%BC%89_260617.pdf) 標準HTML監視に6月17日付要項 p.2 を追加する。 |
| 2026 春季JO（年齢別・CS） | `joc-spring-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/09/49%E5%9B%9E%E6%98%A5%E5%AD%A3JO%E5%A4%A7%E4%BC%9A%E8%A6%81%E9%A0%85%E4%BF%AE%E6%AD%A32026.1122%EF%BC%89.pdf) 監視台帳に11月22日改訂要項 p.3 を追加する。公式HTMLの分区切りは要照合。 |
| 2026 夏季JO（年齢別・CS） | `joc-summer-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/07/49%E5%9B%9EJO%E7%AB%B6%E6%B3%B3.pdf) 競泳大会ページ最新の要項（2026年7月掲載）p.2 を監視対象に加える。 |
| 2026 第102回日本選手権（一般・ジュニア） | `japan-championship-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-04_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9%EF%BC%88%E7%AB%B6%E6%B3%B3%EF%BC%89_260617.pdf) 既存PDF監視に6月17日付要項 p.2 を追加する。 |
| 2026 ジャパンオープン | `japan-open-2026` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/03/26-22_%E3%82%B8%E3%83%A3%E3%83%91%E3%83%B3%E3%82%AA%E3%83%BC%E3%83%97%E3%83%B32026_260709.pdf) 既存のHTML・7月9日付要項 PDF の組み合わせを監視する。 |
| 2027 第103回日本選手権（一般・ジュニア） | `japan-championship-2027（未登録）` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/12/27-01_%E6%97%A5%E6%9C%AC%E9%81%B8%E6%89%8B%E6%A8%A9%EF%BC%88%E7%AB%B6%E6%B3%B3%EF%BC%891127%E8%A8%82%E6%AD%A3%EF%BC%89.pdf) 2026年12月3日公開の新規大会要項 p.2 を、2026年度版と独立して監視する。 |
| 2027 国際大会派遣（個人4区分） | `national-selection-2027` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2026/11/2027%E5%B9%B4%E5%BA%A6%E5%9B%BD%E9%9A%9B%E5%A4%A7%E4%BC%9A%E6%B4%BE%E9%81%A3%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2-202611.18%E7%8F%BE%E5%9C%A8.pdf) 派遣標準 PDF p.1 と大会別選考方法 PDF の両方を監視する。 |
| 2026 強化標準（7区分） | `jsf-development` | [採用した公式PDF](https://aquatics.or.jp/fwp/wp-content/uploads/2025/11/2026%E5%B9%B4%E5%BA%A6%E3%82%A4%E3%83%B3%E3%82%BF%E3%83%BC%E3%83%8A%E3%82%B7%E3%83%A7%E3%83%8A%E3%83%AB%E3%83%BB%E3%83%8A%E3%82%B7%E3%83%A7%E3%83%8A%E3%83%AB%E9%81%B8%E6%89%8B%E6%A8%99%E6%BA%96%E8%A8%98%E9%8C%B2-11.6%E7%8F%BE%E5%9C%A8.pdf) 委員会告知とそこからリンクする標準 PDF p.1 を監視する。 |
