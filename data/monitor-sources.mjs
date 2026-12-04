const aquatics = "https://aquatics.or.jp";
const kagoshima = "https://www.kagoshima-swim.com/new/wp-content/uploads/2026";
const notice = (title, url) => ({ title, url });
const westernPdf = "https://nagasaki-swim.jp/wp-content/uploads/2026/02/2026西日本年齢別.pdf";
const kagoshimaChampionshipPdf = `${kagoshima}/05/20260704_001rev2.pdf`;
const sakurajimaPdf = `${kagoshima}/02/74f1be3404d04a86c64926d3661da4db.pdf`;
const japanOpenPdf = `${aquatics}/fwp/wp-content/uploads/2026/03/26-22_ジャパンオープン2026_260709.pdf`;
const japanChampionship2027Pdf = `${aquatics}/fwp/wp-content/uploads/2026/12/27-01_日本選手権（競泳）1127訂正）.pdf`;
const hokurikuNotices = [
  notice("北陸 競技会日程", "https://sc-hokuriku.jp/competition/"),
  notice("北陸 お知らせ", "https://sc-hokuriku.jp/news/"),
];
const shikokuNotices = [
  notice("日本SC協会四国支部 競技会日程", "https://sc-shikoku.net/?page_id=114"),
  notice("日本SC協会高知地域 競技会情報", "https://sc-shikoku.net/kochi/?page_id=13"),
];
const watch = (group, id, title, url, extra = {}) => ({ group, id, title, url, mode: "watch", ...extra });
const jo = (kind, season, round, rowCount, path, mode, extra = {}) => ({
  group: "national",
  id: `joc-${kind === "夏" ? "summer" : "spring"}-${season}`,
  title: `第${round}回 全国JO${kind}季`,
  url: `${aquatics}/swim/japan_record/${path}/`,
  mode,
  profile: { type: "joc-html", season, round, kind, rowCount },
  edition: { level: "national", season, name: `全国JOCジュニアオリンピックカップ${kind}季水泳競技大会`, courses: ["SCM", "LCM"] },
  ...extra,
});
const qualificationAgePaths = [
  ["over19", "19歳以上"], ["17-18", "17〜18歳"], ["15-16", "15〜16歳"],
  ["14", "14歳"], ["13", "13歳"], ["12", "12歳"], ["11", "11歳"],
  ["10", "10歳"], ["09", "9歳"], ["under08", "8歳以下"],
];
const qualificationTables = [["mens", "男子"], ["woman", "女子"]].flatMap(([category, sex]) =>
  qualificationAgePaths.map(([path, age]) => watch("qualification", `jsf-qualification-${category}-${path}`,
    `2026年度 競泳資格級 ${sex}${age}`, `${aquatics}/swim/qualification/${category}_${path}/`,
    { scope: { season: 2026, sex, age } })));

export const monitorSources = [
  watch("regional", "hokkaido-junior-indoor", "北海道ジュニア室内", "https://hokkaido-swim.com/公式公認競技会日程/", {
    match: "ジュニア室内",
    documents: [{ title: "第33回北海道ジュニア室内 要項・参加標準", url: "https://hokkaido-swim.com/wp-content/uploads/2026/03/3.19-2026年度北海道ジュニア室内要項0319.pdf", pages: [1, 3] }],
  }),
  watch("regional", "hokkaido-championship", "北海道選手権", "https://hokkaido-swim.com/公式公認競技会日程/", {
    match: "北海道選手権",
    documents: [{ title: "第81回北海道選手権・国スポ予選 大会要項", url: "https://hokkaido-swim.com/wp-content/uploads/2026/04/2026-北海道選手権・国スポ予選.pdf" }],
  }),
  watch("regional", "hokkaido-new-year", "第53回 JSCA新年フェスティバル北海道", "https://sc-hokkaido.jp/free/kyougi", {
    match: "新年", scope: { season: 2026, round: 53, meetingDate: "2027-01-10" },
    documents: [
      { title: "第53回JSCA新年フェスティバル 訂正要項", url: "https://cdn.goope.jp/15258/261107111851-6aee8a8bba5d8.pdf", pages: [1] },
      { title: "第53回JSCA新年フェスティバル 参加標準記録表", url: "https://cdn.goope.jp/15258/261105175840-6aec454003053.pdf", pages: [1] },
    ],
  }),
  watch("regional", "tohoku-junior", "東北ジュニア", "https://tohokuswim.net/aomori/?page_id=5494", {
    match: "ジュニア",
    documents: [{ title: "第52回東北ジュニア 要項・参加標準", url: "https://tohokuswim.net/aomori/wp/wp-content/uploads/2026/02/20260509_第52回東北ジュニア選手権水泳競技大会要項.pdf", pages: [1, 3] }],
  }),
  watch("regional", "ibaraki-yume", "いきいき茨城ゆめカップ", "https://b3dd16ff-a684-4c41-bfb8-612ebbde3578.filesusr.com/ugd/176d24_34ea3ef8dc8a4a2784215d2b56b335d6.pdf"),
  watch("regional", "hokuriku-club", "北陸クラブ対抗", "https://sc-hokuriku.jp/_wp/wp-content/uploads/2026/03/競技会要項2026年度.pdf", { match: "クラブ対抗", notices: hokurikuNotices }),
  watch("regional", "hokuriku-new-year", "新年フェス北陸", "https://sc-hokuriku.jp/_wp/wp-content/uploads/2026/03/競技会要項2026年度.pdf", { match: "新年", notices: hokurikuNotices }),
  watch("regional", "shinetsu-grade", "信越小学生学年別", "https://scshin-etsu.jp/2026/guide/20260628.pdf", {
    match: "学年別", notices: [notice("日本SC協会信越支部 競技会情報", "https://scshin-etsu.jp/championships")],
  }),
  watch("regional", "hamanawan", "第40回 浜名湾短水路", "https://www.shizuoka-swim.jp/08hamanawantansui.pdf", {
    mode: "shadow", match: "浜名湾短水路", pages: [2, 3],
    notices: [notice("静岡県水泳連盟 競泳の競技会日程", "https://www.shizuoka-swim.jp/kyougi_kyouei.html")],
    scope: { season: 2026, round: 40, conditions: "静岡県選手登録・県外選手登録、学年区分", meetingDate: "2026-06-27〜28" },
  }),
  watch("regional", "chubu-junior", "中部日本ジュニア", "https://iswim.jp/wp-content/uploads/2026/03/中部ジュニア.pdf"),
  watch("regional", "tokai-short-course", "JSCA東海短水路", "https://sc-tokai.net/wp-content/uploads/2026/09/373b2e37e895e4eb8a13b45267c3744e.pdf", {
    documents: [{ title: "JSCA東海短水路が指定する2026年度水泳資格表", url: "https://nagasaki-swim.jp/wp-content/uploads/2025/04/2026shikakukyu.pdf" }],
  }),
  watch("regional", "kinki-sc", "近畿SC選手権", "https://sc-kinki.net/bp-2026-3-13/", {
    documents: [{ title: "第42回JSCA近畿SC選手権地区対抗 開催要項", url: "https://sc-kinki.net/wp-content/uploads/2026/03/第42回JSCA近畿SC選手権地区対抗水泳競技大会開催要項0305-1.pdf", pages: [1, 2] }],
  }),
  watch("regional", "kansai-junior", "関西選手権ジュニア", "https://kyoto-swim.org/hp/wp-content/uploads/2026/03/youkou_kansaijr2026.pdf"),
  watch("regional", "wakayama-open", "わかやまオープン", "https://www.wakayama-swim.or.jp/schedule/2026/3026619/3026619.pdf", {
    match: "わかやまオープン", notices: [notice("和歌山県水泳連盟 2026年度競技会日程", "https://www.wakayama-swim.or.jp/schedule/2026/index.html")],
  }),
  watch("regional", "chugoku-spring", "中国春季", "https://swim34.org/?page_id=4574", {
    match: "春季",
    documents: [{ title: "中国春季が指定する2025年度水泳資格表・4月26日改訂版", url: "https://nagasaki-swim.jp/wp-content/uploads/2025/05/2025_資格級改訂版.pdf" }],
  }),
  watch("regional", "chugoku-students", "中国小中高選手権", "https://swim34.org/?page_id=4574", { match: "小中高" }),
  watch("regional", "kirara-cup", "きららカップ", "http://ymgswim.or.jp/Swimming/2026/3526798/3526798-20261029.pdf", { manualOnly: true }),
  watch("regional", "shikoku-sc", "四国SC対抗", "https://sc-shikoku.net/kochi/wp-content/uploads/2026/02/52_ScTaiko_yoko.pdf", {
    match: "対抗", notices: shikokuNotices,
    documents: [{ title: "四国SC対抗 参加標準訂正表", url: "https://sc-shikoku.net/wp-content/uploads/2026/03/2025-5-hyoujyun-teisei.pdf", pages: [1] }],
  }),
  watch("regional", "shikoku-children", "四国学童選手権", "https://www.swim-kochi.org/meet/id/cml4zh8qt000ca0x9gtwhv6vk", {
    documents: [{ title: "第55回四国学童選手権 大会要項", url: "https://nzprheefai1ubld0.public.blob.vercel-storage.com/files/mfle04el.pdf", pages: [1] }],
  }),
  watch("regional", "shikoku-new-year", "新年フェス四国", "https://sc-shikoku.net/kochi/wp-content/uploads/2026/11/26_sinnen_Yoko.pdf", {
    match: "新年", notices: shikokuNotices,
    documents: [{ title: "新年フェス四国 参加標準訂正表", url: "https://sc-shikoku.net/wp-content/uploads/2026/10/2026年度四国大会参加標準記録2026.3.10訂正分.pdf", pages: [1] }],
  }),
  watch("regional", "kyushu-sc-spring", "全九州SC春季", "https://saga-swim.jp/wp-content/uploads/2026/01/00-01-2025全九州春季）標準記録.pdf", { scope: { season: 2025 } }),
  watch("regional", "western-age-group", "西日本年齢別", "https://www.fukuoka-swim.com/202605nishinihon/", {
    match: "西日本年齢別",
    edition: { level: "kyushu", season: 2026, name: "西日本年齢別", courses: ["ANY"] },
    editionEvidenceUrls: [westernPdf],
    documents: [{ title: "2026年度 参加標準記録（確定）", url: westernPdf, pages: [1] }],
  }),
  watch("regional", "kyushu-sc-summer", "全九州SC夏季", "https://www.oita-swim.com/swim/2026/etc/20260730-31_StandardRecord.pdf", {
    match: "標準記録", notices: [notice("全九州SC夏季 競技会情報", "https://www.oita-swim.com/swim/2026/All-KyushuSC/20260730-31.html")],
    documents: [{ title: "第49回全九州SC夏季 別府会場要項", url: "https://www.oita-swim.com/swim/2026/All-KyushuSC/20260730-31_Outline.pdf" }],
  }),
  watch("regional", "kyushu-junior", "九州ジュニア", "https://www.fukuoka-swim.com/kyushujunior2026/", {
    documents: [{ title: "第58回九州ジュニア 8月31日版実施要項", url: "https://www.fukuoka-swim.com/wp-content/uploads/2026/08/【福岡県開催】2026年度第58回九州ジュニア水泳競技大会実施要項_20260831.pdf", pages: [1, 2] }],
  }),
  watch("regional", "kyushu-cup", "第47回 九州カップ", "https://www.fukuoka-swim.com/4026702/", {
    mode: "shadow", match: "九州カップ", scope: { season: 2026, round: 47, conditions: "日水連資格級の参加標準表", meetingDate: "2027-02-06〜07" },
    documents: [{ title: "第47回九州カップ参加標準記録", url: "https://www.fukuoka-swim.com/wp-content/uploads/2026/11/第４７回九州カップ水泳競技大会参加標準記録.pdf", pages: [1] }],
  }),
  watch("shared", "tokyo-sc-invitational", "東京SC招待", "https://tokyo-swim.org/?p=21685", {
    documents: [
      { title: "第57回東京SC招待 参加標準記録", url: "https://tokyo-swim.org/wp/wp-content/uploads/2025/10/26.57invitation_swim_record.pdf", pages: [1] },
      { title: "第57回東京SC招待 大会要項", url: "https://tokyo-swim.org/wp/wp-content/uploads/2025/10/26.57invitation_swim_info1.pdf" },
    ],
  }),
  watch("shared", "konami-open", "コナミオープン", "https://www.konamiopen.jp/2027/file/information_1st.pdf"),
  watch("national", "jsf-swimming", "日本水泳連盟 競泳・標準記録目次", `${aquatics}/swim/`, { match: "標準記録" }),
  watch("national", "national-standards-2026", "日本水泳連盟 2026年度参加標準記録", `${aquatics}/committee_news/58167/`),
  watch("national", "national-high-school-2026", "2026年度 日本高等学校選手権", `${aquatics}/swim/japan_record/2026/03/`, {
    documents: [{ title: "第94回日本高等学校選手権 大会要項", url: `${aquatics}/fwp/wp-content/uploads/2026/03/26-10-1_高校総体・高校選手権（インターハイ）（競泳）_260315.pdf`, pages: [6] }],
  }),
  watch("national", "national-middle-school-2026", "2026年度 全国中学校水泳競技大会", `${aquatics}/swim/japan_record/2026/04/`, {
    documents: [{ title: "第66回全国中学校水泳競技大会 8月改訂要項", url: "https://swim.zenchuu.jp/cms/wp-content/uploads/2026/08/第６６回全国中学校水泳競技大会（広島大会）ver.2.pdf", pages: [4] }],
  }),
  watch("national", "national-university-2026", "2026年度 日本学生選手権", `${aquatics}/swim/japan_record/2026/06/`, {
    documents: [{ title: "第102回日本学生選手権 大会要項", url: `${aquatics}/fwp/wp-content/uploads/2026/03/26-15-1_日本学生選手権（インカレ）（競泳）_260617.pdf`, pages: [2] }],
  }),
  watch("national", "japan-championship-2026", "2026年度 日本選手権・ジュニア特例枠", `${aquatics}/fwp/wp-content/uploads/2026/03/2026標準記録_日本選手権_260315-1.pdf`, {
    pages: [1],
    documents: [{ title: "第102回日本選手権 6月17日版大会要項", url: `${aquatics}/fwp/wp-content/uploads/2026/03/26-04_日本選手権（競泳）_260617.pdf`, pages: [2] }],
  }),
  watch("national", "japan-championship-2027", "第103回 日本選手権・ジュニア特例枠", `${aquatics}/tournament/66319/`, {
    scope: { season: 2027, round: 103 },
    documents: [{ title: "第103回日本選手権 大会要項", url: japanChampionship2027Pdf, pages: [2] }],
  }),
  watch("national", "japan-open-2026", "ジャパンオープン2026", `${aquatics}/swim/japan_record/2026/10/`, {
    mode: "eligible",
    profile: { type: "japan-open-html", season: 2026, rowCount: 64 },
    edition: { level: "national", season: 2026, name: "ジャパンオープン", courses: ["SCM", "LCM"] },
    pdfCounterpart: japanOpenPdf,
    documents: [{ title: "ジャパンオープン2026大会要項", url: japanOpenPdf, pages: [1, 2] }],
  }),
  jo("夏", 2026, 49, 360, "2026/05", "shadow", {
    notificationOnly: true,
    match: "夏季",
    notices: [{ title: "日本水泳連盟 2026年度参加標準記録の告知", url: `${aquatics}/committee_news/58167/` }],
    documents: [
      { title: "第49回夏季JO参加標準記録（PDF）", url: `${aquatics}/fwp/wp-content/uploads/2026/03/2026標準記録_夏季ＪＯ_260315.pdf`, pages: [1] },
      { title: "第49回夏季JO 7月版大会要項", url: `${aquatics}/fwp/wp-content/uploads/2026/07/49回JO競泳.pdf`, pages: [2] },
    ],
    scope: { season: 2026, round: 49, conditions: "男女・短水路／長水路・年齢区分" },
  }),
  jo("春", 2025, 48, 368, "2025/11", "eligible"),
  jo("春", 2026, 49, 368, "2026/11", "watch", {
    notificationOnly: true,
    documents: [{ title: "第49回春季JO 11月22日改訂大会要項", url: `${aquatics}/fwp/wp-content/uploads/2026/09/49回春季JO大会要項修正2026.1122）.pdf`, pages: [3] }],
  }),
  watch("qualification", "jsf-qualification-index", "日本水泳連盟 2026年度競泳資格級目次", `${aquatics}/swim/`, { match: "資格級" }),
  ...qualificationTables,
  watch("development", "jsf-development", "日本水泳連盟 2026年度インター・ナショナル強化標準", `${aquatics}/committee_news/56717/`, {
    documents: [{ title: "2026年度インターナショナル・ナショナル選手標準記録", url: `${aquatics}/fwp/wp-content/uploads/2025/11/2026年度インターナショナル・ナショナル選手標準記録-11.6現在.pdf`, pages: [1] }],
  }),
  watch("selection", "national-selection-2027", "2027年度 国際大会選考・派遣標準記録", `${aquatics}/trial/66182/`, {
    match: "派遣標準記録",
    documents: [
      { title: "2027年度国際大会派遣標準記録", url: `${aquatics}/fwp/wp-content/uploads/2026/11/2027年度国際大会派遣標準記録-202611.18現在.pdf`, pages: [1] },
      { title: "令和9年度国際大会選手選考方法", url: `${aquatics}/fwp/wp-content/uploads/2026/11/令和9年度国際大会選手選考方法-2026.11.18現在.pdf` },
    ],
  }),
  watch("kagoshima", "kagoshima-championship", "鹿児島県選手権・夏季JO予選", kagoshimaChampionshipPdf, {
    pages: [5],
    edition: { level: "kagoshima", season: 2026, name: "鹿児島県選手権（兼 全国JOCジュニアオリンピックカップ夏季予選）", courses: ["ANY"] },
    editionEvidenceUrls: [kagoshimaChampionshipPdf],
  }),
  watch("kagoshima", "sakurajima-cup", "桜島カップ", sakurajimaPdf, {
    pages: [1], edition: { level: "kagoshima", season: 2026, name: "桜島カップ", courses: ["ANY"] }, editionEvidenceUrls: [sakurajimaPdf],
  }),
  watch("kagoshima", "kagoshima-short-course", "第46回 鹿児島県短水路記録会", `${kagoshima}/09/20261101_001.pdf`, {
    match: "鹿児島県短水路水泳記録会", scope: { season: 2026, round: 46 },
    notices: [notice("第46回鹿児島県短水路水泳記録会 大会案内", "https://www.kagoshima-swim.com/competition/【大会案内】第46回鹿児島県短水路水泳記録会につ/")],
  }),
];

export const monitorSourceById = new Map(monitorSources.map((source) => [source.id, source]));
