export const AFFILIATION_STORAGE_KEY = "standard_affiliation_prefecture_v1";

const PREFECTURE_NAMES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府",
  "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県",
  "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県",
  "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

export const PREFECTURES = PREFECTURE_NAMES.map((name, index) => ({
  code: String(index + 1).padStart(2, "0"), name,
}));

const DISTRICTS = [
  { code: "hokkaido", name: "北海道", prefectures: [1] },
  { code: "tohoku", name: "東北", prefectures: [2, 3, 4, 5, 6, 7] },
  { code: "kanto", name: "関東", prefectures: [8, 9, 10, 11, 12, 13, 14, 19] },
  { code: "hokuriku", name: "北陸", prefectures: [16, 17, 18] },
  { code: "shinetsu", name: "信越", prefectures: [15, 20] },
  { code: "tokai", name: "東海", prefectures: [21, 22, 23, 24] },
  { code: "kinki", name: "近畿", prefectures: [25, 26, 27, 28, 29, 30] },
  { code: "chugoku", name: "中国", prefectures: [31, 32, 33, 34, 35] },
  { code: "shikoku", name: "四国", prefectures: [36, 37, 38, 39] },
  { code: "kyushu", name: "九州", prefectures: [40, 41, 42, 43, 44, 45, 46, 47] },
] as const;

export function isPrefectureCode(value: unknown): value is string {
  return typeof value === "string" && PREFECTURES.some((item) => item.code === value);
}

export function getDistrict(prefecture: string | null | undefined) {
  return DISTRICTS.find(({ prefectures }) => (prefectures as readonly number[]).includes(Number(prefecture)));
}

export function isDistrictCode(value: string) {
  return DISTRICTS.some(({ code }) => code === value);
}

export function readAffiliation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(AFFILIATION_STORAGE_KEY);
    return isPrefectureCode(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeAffiliation(value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(AFFILIATION_STORAGE_KEY);
    else window.localStorage.setItem(AFFILIATION_STORAGE_KEY, value);
  } catch {
    // Keep the current selection usable when local storage is unavailable.
  }
}

export function formatGrade(grade: number) {
  if (grade <= 6) return `小学${grade}年`;
  if (grade <= 9) return `中学${grade - 6}年`;
  if (grade <= 12) return `高校${grade - 9}年`;
  return "高校卒業相当以上";
}

export function formatRegion(region: string | null) {
  if (region === null) return "共通";
  const district = DISTRICTS.find(({ code }) => region === `district:${code}`);
  if (district) return district.name;
  const outsideDistrict = DISTRICTS.find(({ code }) => region === `district:${code}-out`);
  if (outsideDistrict) return `${outsideDistrict.name}地区外`;
  const [rawCode, scope] = region.split("-");
  const code = rawCode === "kagoshima" ? "46" : rawCode;
  const prefecture = PREFECTURES.find((item) => item.code === code);
  if (!prefecture) return region;
  if (scope === "in") return `${prefecture.name}内`;
  if (scope === "out") return `${prefecture.name}外`;
  return prefecture.name;
}
