import { describe, expect, it } from "vitest";

import {
  formatStandardTime,
  groupMeets,
  resolveGroupCourse,
  resolveGroupVariant,
  standardScopeLabel,
  type SearchMeetResult,
} from "@/lib/standard-presentation";

function meet(
  meetId: string,
  meetName: string,
  meetSeason: number,
  meetCourse: SearchMeetResult["meet_course"],
): SearchMeetResult {
  return {
    meet_id: meetId,
    meet_name: meetName,
    meet_season: meetSeason,
    meet_course: meetCourse,
    items: [{ event_code: "FR_50", age: 12, time: "29.80" }],
  };
}

describe("groupMeets", () => {
  it("keeps first-seen meet order, chooses the newest duplicate course, and orders courses", () => {
    const input = [
      meet("spring-scm-2025", "春季大会", 2025, "SCM"),
      meet("spring-any", "春季大会", 2025, "ANY"),
      meet("regional-scm", "九州カップ", 2026, "SCM"),
      meet("spring-lcm", "春季大会", 2026, "LCM"),
      meet("spring-scm-2026", "春季大会", 2026, "SCM"),
    ];
    const before = input.map((value) => value.meet_id);

    const groups = groupMeets("national", input);

    expect(groups.map((group) => group.name)).toEqual(["春季大会", "九州カップ"]);
    expect(groups[0]).toMatchObject({ key: "national:春季大会", name: "春季大会" });
    expect(groups[0].courses.map((value) => value.meet_id)).toEqual([
      "spring-lcm",
      "spring-scm-2026",
      "spring-any",
    ]);
    expect(input.map((value) => value.meet_id)).toEqual(before);
  });

  it("includes level in the stable group key", () => {
    const results = [meet("same-name", "選手権", 2026, "LCM")];

    expect(groupMeets("national", results)[0].key).toBe("national:選手権");
    expect(groupMeets("kyushu", results)[0].key).toBe("kyushu:選手権");
  });

  it("groups courses by edition and keeps venue names only in the saved identities", () => {
    const results = [
      { ...meet("first-scm", "選手権", 2026, "SCM"), edition_id: "first", meet_round: "第1回", meet_venue: "市民プール" },
      { ...meet("second-scm", "選手権", 2026, "SCM"), edition_id: "second", meet_round: "第2回", meet_venue: "市民プール" },
      { ...meet("first-lcm", "選手権", 2026, "LCM"), edition_id: "first", meet_round: "第1回", meet_venue: "市民プール" },
    ];
    const groups = groupMeets("national", results);
    expect(groups.map(({ name }) => name)).toEqual(["選手権（第1回）", "選手権（第2回）"]);
    expect(groups.map(({ key }) => key)).toEqual(["national:選手権（第1回・市民プール）", "national:選手権（第2回・市民プール）"]);
    expect(groups[0].courses.map(({ meet_id }) => meet_id)).toEqual(["first-lcm", "first-scm"]);
    expect(groups[1].courses.map(({ meet_id }) => meet_id)).toEqual(["second-scm"]);
  });

  it("joins the two JO seasons without using older or held aliases as a time fallback", () => {
    const name = "全国JOCジュニアオリンピックカップ春季水泳競技大会";
    const results = [
      meet("older", name, 2025, "SCM"),
      meet("legacy", "春季JO", 2026, "LCM"),
      { ...meet("held", name, 2026, "LCM"), status: "held" as const, meet_round: "第49回", items: [] },
      meet("old-cs", `${name}（チャンピオンシップ）`, 2025, "LCM"),
      meet("summer", "全国JOCジュニアオリンピックカップ夏季水泳競技大会", 2026, "SCM"),
      meet("trial", "鹿児島県選手権（兼 全国JOCジュニアオリンピックカップ夏季予選）", 2026, "LCM"),
    ];
    const [jo, separate] = groupMeets("national", results);
    expect([jo.key, separate.courses[0].meet_id]).toEqual(["national:series:jo", "trial"]);
    const spring = resolveGroupVariant(jo, "spring")!;
    expect(spring.editions.map((rows) => rows.map(({ meet_id }) => meet_id))).toEqual([["held"], []]);
    expect(resolveGroupCourse(spring, "SCM").meet_id).toBe("held");
    expect(resolveGroupVariant(jo, "summer")?.courses[0].meet_id).toBe("summer");
  });

  it("uses the evidence-backed edition to remove a same-year legacy duplicate", () => {
    const results = [
      meet("legacy", "日本選手権", 2027, "LCM"),
      { ...meet("current", "日本選手権", 2027, "LCM"), meet_round: "第103回", meet_venue: "東京アクアティクスセンター" },
    ];
    expect(groupMeets("national", results)[0].courses.map(({ meet_id }) => meet_id)).toEqual(["current"]);
  });

  it("keeps known series' distinct same-year events apart, preserving the held event", () => {
    const results = [
      meet("legacy", "日本選手権", 2027, "LCM"),
      { ...meet("first", "日本選手権", 2027, "LCM"), meet_round: "第103回", meet_venue: "東京" },
      { ...meet("second", "日本選手権", 2027, "LCM"), meet_round: "第104回", meet_venue: "大阪", status: "held" as const },
    ];
    const cards = groupMeets("national", results);
    expect(cards).toHaveLength(2);
    expect(cards.map(({ name }) => name)).toEqual(["日本選手権", "日本選手権（第104回）"]);
    expect(cards[1].key).toBe("national:series:japan-championship:第104回・大阪");
    expect(cards.flatMap(({ courses }) => courses.map(({ meet_id }) => meet_id))).toEqual(["first", "second"]);
    expect(cards[1].courses[0].status).toBe("held");
  });

  it("includes newly named official categories without matching other events' names by substring", () => {
    const results = [
      meet("selection-s", "国際大会派遣標準（個人・派遣S）", 2027, "LCM"),
      { ...meet("selection-c", "国際大会派遣標準（個人・派遣Ⅲ）", 2027, "LCM"), terms: { kind: "selection" as const } },
      { ...meet("ineligible", "地域・国際大会派遣標準（個人・派遣Ⅲ）", 2027, "LCM"), terms: { kind: "selection" as const } },
    ];
    const groups = groupMeets("national", results);
    expect(groups).toHaveLength(2);
    const variant = resolveGroupVariant(groups[0]);
    expect(variant?.categories.at(-1)?.label).toBe("派遣Ⅲ");
    expect(variant?.editions.at(-1)?.[0].meet_id).toBe("selection-c");
  });
});

describe("resolveGroupCourse", () => {
  it("uses the preferred course when available", () => {
    const group = groupMeets("national", [
      meet("scm", "選手権", 2026, "SCM"),
      meet("lcm", "選手権", 2026, "LCM"),
    ])[0];

    expect(resolveGroupCourse(group, "SCM").meet_id).toBe("scm");
  });

  it("falls back in LCM, SCM, ANY order when the preferred course is absent", () => {
    const withLongCourse = groupMeets("national", [
      meet("any", "選手権", 2026, "ANY"),
      meet("lcm", "選手権", 2026, "LCM"),
    ])[0];
    const shortOnly = groupMeets("national", [meet("scm", "別大会", 2026, "SCM")])[0];

    expect(resolveGroupCourse(withLongCourse, "SCM").meet_id).toBe("lcm");
    expect(resolveGroupCourse(shortOnly, "ANY").meet_id).toBe("scm");
  });
});

describe("formatStandardTime", () => {
  it("removes zero minutes while preserving hundredths and minute values", () => {
    expect(formatStandardTime("00:34.19")).toBe("34.19");
    expect(formatStandardTime("00:09.05")).toBe("9.05");
    expect(formatStandardTime("01:14.59")).toBe("1:14.59");
    expect(formatStandardTime("10:00.00")).toBe("10:00.00");
  });

  it("uses an em dash for invalid values", () => {
    expect(formatStandardTime("")).toBe("—");
    expect(formatStandardTime("1:60.00")).toBe("—");
    expect(formatStandardTime("34.1")).toBe("—");
  });
});

describe("official class labels", () => {
  const row = { event_code: "FR_50", time: "25.01", age_min: 0, age_max: 120, grade_min: 1, grade_max: 3, region: null };
  const ibaraki = {
    ...meet("ibaraki", "いきいき茨城ゆめカップ（関東地域春季）", 2026, "ANY"),
    terms: { sourceUrl: "https://b3dd16ff-a684-4c41-bfb8-612ebbde3578.filesusr.com/ugd/176d24_34ea3ef8dc8a4a2784215d2b56b335d6.pdf" },
  };

  it("uses the Ibaraki edition's school names and retains other applicable conditions", () => {
    const scopes = [[1, 3], [4, 5], [6, 7], [8, 9], [10, 12], [13, 13]];
    expect(scopes.map(([grade_min, grade_max]) => standardScopeLabel({ ...row, grade_min, grade_max }, ibaraki)))
      .toEqual(["小3以下", "小4・5", "小6・中1", "中2・3", "高校生", "大学生以上"]);
    expect(standardScopeLabel({ ...row, age_max: 9, region: "08-in" }, ibaraki)).toBe("9歳以下・小3以下・茨城県内");
    expect(standardScopeLabel(row, { ...ibaraki, meet_season: 2027 })).toBe("小学1〜3年");
    expect(standardScopeLabel(row, { ...ibaraki, terms: { sourceUrl: "https://example.org/corrected-terms.pdf" } })).toBe("小学1〜3年");
  });

  it("distinguishes the official high-school and adult scopes without expanding their ages", () => {
    const wakayama = {
      ...meet("waka", "わかやまオープン水泳競技大会", 2026, "ANY"),
      terms: { sourceUrl: "https://www.wakayama-swim.or.jp/schedule/2026/3026619/3026619.pdf" },
    };
    const konami = {
      ...meet("konami", "コナミオープン水泳競技大会", 2026, "SCM"),
      terms: { sourceUrl: "https://www.konamiopen.jp/2027/file/information_1st.pdf" },
    };
    const age18 = { ...row, age_min: 18, age_max: 18, grade_min: 10, grade_max: 12 };
    expect(standardScopeLabel(age18, wakayama)).toBe("18歳・高校生");
    expect(standardScopeLabel({ ...age18, grade_min: 13, grade_max: 13 }, wakayama)).toBe("18歳・大学生・社会人");
    expect(standardScopeLabel({ ...age18, age_min: 17 }, konami)).toBe("17〜18歳・高校生");
  });
});
