import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ResultSearch } from "@/components/result-client";
import { AFFILIATION_STORAGE_KEY } from "@/lib/affiliation";
import { SEARCH_LAST_INPUT_STORAGE_KEY } from "@/lib/last-search-input";
import type { SearchMeetResult } from "@/lib/standard-presentation";
import { STANDARD_VIEW_PREFERENCES_STORAGE_KEY } from "@/lib/standard-view-preferences";
import { resolveWeeklyHealth } from "@/lib/weekly-schedule";

type Level = "national" | "kyushu" | "kagoshima";
type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function response({
  gender = "M",
  targetAges = [11],
  overrides = {},
}: { gender?: "M" | "F"; targetAges?: number[]; overrides?: Partial<Record<Level, SearchMeetResult[]>> } = {}) {
  return {
    targetAges, gender, course: "ANY", season: null,
    results: {
      national: [],
      kyushu: [],
      kagoshima: [],
      ...overrides,
    },
  };
}

const meet = (level: Level, course: "ANY" | "LCM" | "SCM", time: string, age = 11, name = "全国大会") => ({
  meet_id: `${level}-${course}`, meet_name: name, meet_season: 2026, meet_course: course,
  items: [{ event_code: "FR_50", age, time }],
});

function Harness({ initial = "gender=M&targetAges=11" }: { initial?: string }) {
  const [query, setQuery] = useState(initial);
  return <ResultSearch query={query} onQueryChange={setQuery} />;
}

function json(data: unknown) {
  return Promise.resolve({ ok: true, json: async () => data } as Response);
}

describe("result search", () => {
  it("groups a meet, opens its first result, restores an available saved course, and switches courses", async () => {
    window.localStorage.setItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY, JSON.stringify({
      level: "national", meetByLevel: { national: "national:全国大会" }, courseByMeet: { "national:全国大会": "SCM" },
    }));
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { national: [meet("national", "LCM", "1:01.23"), meet("national", "SCM", "59.87")] } }))));
    const user = userEvent.setup();
    render(<Harness />);

    expect((await screen.findByRole("button", { name: "全国大会（短水路）" })).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("59.87")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "長水路" }));
    expect(screen.getByRole("button", { name: "全国大会（長水路）" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("1:01.23")).not.toBeNull();
  });

  it("distinguishes common and unspecified courses and marks selection and student eligibility", async () => {
    const fixtures: SearchMeetResult[] = [
      { ...meet("national", "ANY", "31.11", 11, "大学大会"), meet_id: "college",
        terms: { requiresEligibilityCheck: true, eligibility: "対象校に在学し、学連登録が必要です。" } },
      { ...meet("national", "ANY", "32.22", 11, "全国杯"), meet_id: "open",
        terms: { kind: "open", bothCourses: true } },
      { ...meet("national", "LCM", "33.33", 11, "国内選考"), meet_id: "selection",
        terms: { kind: "selection", eligibilityPeriod: { start: "1900-01-01", end: "1900-12-31" }, selection: "指定競技会の記録が対象です。" } },
      { ...meet("national", "LCM", "34.44", 11, "強化指定"), meet_id: "development",
        terms: { kind: "development", eligibilityPeriod: { start: "2999-01-01", end: "2999-12-31" } } },
    ];
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { national: fixtures } }))));
    const user = userEvent.setup();
    render(<Harness />);
    expect((await screen.findByRole("button", { name: "大学大会（水路区分なし）" })).getAttribute("aria-expanded")).toBe("true");
    const summary = screen.getByText("条件・公式資料");
    const table = screen.getByRole("table", { name: /参加標準記録/ });
    expect((summary.parentElement as HTMLDetailsElement).open).toBe(false);
    expect(table.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(summary);
    expect((summary.parentElement as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByText("対象校に在学し、学連登録が必要です。")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "全国オープン" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "全国杯（短水路・長水路共通）" })).not.toBeNull();
    expect(screen.getByRole("heading", { name: "派遣標準" })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /国内選考（長水路）.*適用期間終了/ }));
    expect(screen.getByText("適用期間 1900/01/01〜1900/12/31（適用期間終了）")).not.toBeNull();
    expect(screen.getByRole("table", { name: /派遣標準記録/ })).not.toBeNull();
    expect(screen.getByText("指定競技会の記録が対象です。")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "強化標準" })).not.toBeNull();
    expect(screen.getByRole("button", { name: /強化指定（長水路）.*適用開始前/ })).not.toBeNull();
  });

  it("uses the saved Inter-High card without showing either national venue", async () => {
    const interHigh = "日本高等学校選手権（インターハイ）";
    const middleSchool = "全国中学校水泳競技大会";
    const interHighVenue = "インフロニア草津アクアティクスセンター";
    const middleSchoolVenue = "ひろしんビッグウェーブ";
    const key = `national:${interHigh}（第94回・${interHighVenue}）`;
    window.localStorage.setItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY, JSON.stringify({
      level: "national", meetByLevel: { national: key }, courseByMeet: { [key]: "LCM" },
    }));
    const fixtures = [
      { ...meet("national", "LCM", "31.11", 11, middleSchool), meet_venue: middleSchoolVenue, meet_round: "第66回" },
      { ...meet("national", "LCM", "32.22", 11, interHigh), meet_venue: interHighVenue, meet_round: "第94回" },
    ];
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { national: fixtures } }))));
    const user = userEvent.setup();
    render(<Harness />);

    expect((await screen.findByRole("button", { name: `${interHigh}（第94回）（長水路）` })).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("table", { name: `${interHigh}（第94回）・長水路・男子の参加標準記録` })).not.toBeNull();
    expect(screen.getByText("32.22")).not.toBeNull();
    expect(document.body.textContent).not.toContain(interHighVenue);
    await user.click(screen.getByRole("button", { name: `${middleSchool}（第66回）（長水路）` }));
    expect(screen.getByText("31.11")).not.toBeNull();
    expect(document.body.textContent).not.toContain(middleSchoolVenue);
  });

  it("shows the social championship's common table and registration conditions in National", async () => {
    const title = "日本社会人選手権水泳競技大会";
    const registration = "日本水泳連盟の競技者登録区分「5：一般」が対象です。";
    const eligibility = `${registration}18歳未満は親権者の同意が必要です。`;
    const officialUrl = "https://aquatics.or.jp/tournament/57942/";
    const social: SearchMeetResult = {
      ...meet("national", "ANY", "25.01", 11, title),
      meet_round: "第9回",
      terms: { bothCourses: true, requiresEligibilityCheck: true, eligibility, sourceUrl: officialUrl, tie: "allowed" },
      official_rows: [{ event_code: "FR_50", age_min: 0, age_max: 120, grade_min: null, grade_max: null, region: null, time: "00:25.01" }],
    };
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: {
      national: [meet("national", "SCM", "31.11"), social],
    } }))));
    const user = userEvent.setup();
    render(<Harness initial="gender=M&course=SCM&targetAges=11" />);

    const nationalTab = await screen.findByRole("button", { name: /全国\s*2大会/ });
    expect(nationalTab.getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: `${title}（第9回）（短水路・長水路共通）` }));
    expect(screen.getByRole("table", { name: /日本社会人選手権.*男子の参加標準記録/ })).not.toBeNull();
    expect(screen.getByText("25.01")).not.toBeNull();
    expect(screen.getByText(registration).closest("details")).toBeNull();
    const conditions = screen.getByText(eligibility).closest("details");
    expect(conditions?.open).toBe(false);
    expect(screen.queryByRole("columnheader", { name: "11歳" })).toBeNull();
    await user.click(screen.getByText("条件・公式資料"));
    expect(conditions?.open).toBe(true);
    expect(screen.getByRole("link", { name: "適用条件の公式資料" }).getAttribute("href")).toBe(officialUrl);
  });

  it("restores the previous JO season and course with class scopes and one card", async () => {
    const spring = "全国JOCジュニアオリンピックカップ春季水泳競技大会";
    const summer = "全国JOCジュニアオリンピックカップ夏季水泳競技大会";
    const previousKey = `national:${summer}（第49回・東京アクアティクスセンター）`;
    window.localStorage.setItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY, JSON.stringify({
      level: "national", meetByLevel: { national: previousKey }, courseByMeet: { [previousKey]: "SCM" },
    }));
    const row = { event_code: "FR_50", time: "25.31", age_min: 11, age_max: 12, grade_min: null, grade_max: null, region: null };
    const fixtures = [
      { ...meet("national", "LCM", "24.31", 11, spring), official_rows: [{ ...row, time: "24.31" }] },
      { ...meet("national", "SCM", "25.31", 11, summer), official_rows: [row] },
      { ...meet("national", "SCM", "23.85", 11, `${summer}（チャンピオンシップ）`),
        official_rows: [{ ...row, age_min: 0, age_max: 18, time: "23.85", qualification: "review" as const }] },
    ];
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { national: fixtures } }))));
    const user = userEvent.setup();
    render(<Harness />);

    expect((await screen.findByRole("button", { name: /全国\s*1大会/ })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "夏季" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /カップ（JO）（短水路）/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("columnheader", { name: "11〜12歳" })).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "CS" })).not.toBeNull();
    expect(screen.queryByRole("columnheader", { name: "11歳" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "春季" }));
    expect(screen.getByText("24.31")).not.toBeNull();
    expect(screen.queryByText("23.85")).toBeNull();
    await user.click(screen.getByRole("button", { name: "夏季" }));
    expect(screen.getByText("25.31")).not.toBeNull();
    expect(JSON.parse(window.localStorage.getItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY) ?? "{}")).toMatchObject({
      meetByLevel: { national: "national:series:jo" },
      courseByMeet: { "national:series:jo": "SCM" },
      variantByMeet: { "national:series:jo": "summer" },
    });
  });

  it("links only the printed-only Konami value and labels the separate CS scope once", async () => {
    const base = { event_code: "BK_100", age_min: 0, age_max: 120, grade_min: null, grade_max: null, region: null };
    const konami: SearchMeetResult = {
      ...meet("national", "SCM", "1:02.83", 11, "コナミオープン水泳競技大会"),
      terms: { kind: "open", sourceUrl: "https://www.konamiopen.jp/2027/file/information_1st.pdf" },
      official_rows: [
        { ...base, age_max: 11, time: "1:01.98", reference: "printed", qualification: "review" },
        { ...base, time: "1:00.22", class_label: "CS", reference: "scope_unknown", qualification: "review" },
        { ...base, event_code: "FR_100", time: "55.11", class_label: "CS", reference: "scope_unknown", qualification: "review" },
      ],
    };
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ gender: "F", overrides: { national: [konami] } }))));
    render(<Harness initial="gender=F&targetAges=11" />);

    const marker = await screen.findByRole("link", { name: "公式資料3ページ（原本表記・要確認）" });
    expect(marker.parentElement?.textContent).toBe("1:01.98※");
    expect(marker.getAttribute("href")).toBe("https://www.konamiopen.jp/2027/file/information_1st.pdf#page=3");
    expect(screen.getByRole("columnheader", { name: /CS.*対象年齢未記載/ })).not.toBeNull();
    expect(screen.getAllByText("参考・対象年齢未記載")).toHaveLength(1);
    expect(screen.queryByText("条件あり")).toBeNull();
  });

  it("shows the selected region's no-match state", async () => {
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { national: [meet("national", "LCM", "59.87")] } }))));
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("59.87");
    await user.click(screen.getByRole("button", { name: /地区大会\s*0大会/ }));
    expect(screen.getByRole("status").textContent).toContain("地区大会には、選択した条件に該当する標準記録が収録されていません。");
  });

  it("hides the displayed result on condition change and keeps the newest response after an older request finishes late", async () => {
    let resolveSecond: ((value: Response) => void) | undefined;
    let resolveThird: ((value: Response) => void) | undefined;
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn<FetchMock>((_url, init) => {
      signals.push(init?.signal as AbortSignal);
      if (signals.length === 1) return json(response({ gender: "M", targetAges: [11], overrides: { national: [meet("national", "LCM", "31.11")] } }));
      if (signals.length === 2) return new Promise<Response>((resolve) => { resolveSecond = resolve; });
      return new Promise<Response>((resolve) => { resolveThird = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness initial="gender=M&targetAges=11" />);
    await screen.findByText("31.11");
    await user.click(screen.getByRole("button", { name: "女子" }));
    expect(signals[0]?.aborted).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("標準記録を読み込み中");
    expect(screen.queryByText("31.11")).toBeNull();
    await user.click(screen.getByRole("button", { name: "12歳" }));
    expect(signals[1]?.aborted).toBe(true);
    await act(async () => {
      resolveThird?.({ ok: true, json: async () => response({ gender: "F", targetAges: [11, 12], overrides: { national: [meet("national", "LCM", "33.33", 11)] } }) } as Response);
      await Promise.resolve();
    });
    expect(await screen.findByText("33.33")).not.toBeNull();
    await act(async () => {
      resolveSecond?.({ ok: true, json: async () => response({ gender: "F", targetAges: [11], overrides: { national: [meet("national", "LCM", "32.22")] } }) } as Response);
      await Promise.resolve();
    });
    expect(screen.queryByText("32.22")).toBeNull();
    expect(screen.getByText("33.33")).not.toBeNull();
  });

  it("does not fetch with no selected ages, then retries a failed request", async () => {
    const fetchMock = vi.fn<FetchMock>()
      .mockResolvedValueOnce({ ok: false } as Response)
      .mockImplementationOnce(() => json(response({ overrides: { national: [meet("national", "LCM", "58.22")] } })));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness initial="gender=M&targetAges=" />);
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "11歳" }));
    await screen.findByRole("button", { name: "再試行する" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "再試行する" }));
    expect(await screen.findByText("58.22")).not.toBeNull();
  });

  it("removes a displayed table without another request when every age is cleared", async () => {
    const fetchMock = vi.fn<FetchMock>(() => json(response({ overrides: { national: [meet("national", "LCM", "31.11")] } })));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("31.11");
    await user.click(screen.getByRole("button", { name: "11歳" }));
    expect(screen.queryByText("31.11")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("年齢を1つ以上選ぶと");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores anonymous search conditions, clears old player history, and searches again on change", async () => {
    const legacyHistoryKey = "search_history_v1";
    window.localStorage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, JSON.stringify({ playerName: "保存名", gender: "F", course: "SCM", season: "", targetAges: [12] }));
    window.localStorage.setItem(legacyHistoryKey, JSON.stringify([{
      playerName: "履歴選手", gender: "M", course: "LCM", season: "", targetAges: [13], searchedAt: "2026-09-09T00:00:00.000Z",
    }]));
    const fetchMock = vi.fn<FetchMock>(() => json(response({ gender: "F", targetAges: [12], overrides: { national: [meet("national", "SCM", "59.87", 12)] } })));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness initial="" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const fields = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(fields).toMatchObject({ gender: "F", course: "SCM", targetAges: [12] });
    expect(fields).not.toHaveProperty("playerName");
    expect(window.localStorage.getItem(legacyHistoryKey)).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY) ?? "null"))
      .toEqual({ gender: "F", course: "SCM", targetAges: [12] });
    expect(screen.queryByText("選手名・履歴")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /選手名/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "13歳" }));
    await waitFor(() => expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)))
      .toMatchObject({ gender: "F", course: "SCM", targetAges: [12, 13] }));
  });

  it("falls back from a removed saved meet and course to the first available LCM result, then persists the fallback", async () => {
    window.localStorage.setItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY, JSON.stringify({
      level: "kyushu", meetByLevel: { kyushu: "kyushu:廃止大会" }, courseByMeet: { "kyushu:廃止大会": "SCM" },
    }));
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({ overrides: { kyushu: [meet("kyushu", "LCM", "31.11", 11, "新大会")] } }))));
    render(<Harness />);
    await screen.findByText("31.11");
    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY) ?? "{}")).toMatchObject({
        level: "kyushu", meetByLevel: { kyushu: "kyushu:新大会" }, courseByMeet: { "kyushu:新大会": "LCM" },
      });
    });
  });

  it("still searches when local storage throws on reads and writes", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("disabled"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("disabled"); });
    const fetchMock = vi.fn<FetchMock>(() => json(response({ overrides: { national: [meet("national", "LCM", "31.11")] } })));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    expect(await screen.findByText("31.11")).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("saves the affiliation and searches again with the chosen district and grade", async () => {
    const fetchMock = vi.fn<FetchMock>(() => json(response()));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("group", { name: "地域" });
    await user.selectOptions(screen.getByLabelText("所属都道府県"), "22");
    await user.selectOptions(screen.getByLabelText("学年（大会時点）"), "5");
    await screen.findByRole("button", { name: /東海\s*0大会/ });
    expect(localStorage.getItem(AFFILIATION_STORAGE_KEY)).toBe("22");
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ prefecture: "22", grade: 5 });
  });

  it("leaves a stored Kagoshima tab when the user changes to another prefecture", async () => {
    window.localStorage.setItem(AFFILIATION_STORAGE_KEY, "46");
    window.localStorage.setItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY, JSON.stringify({
      level: "kagoshima", meetByLevel: {}, courseByMeet: {},
    }));
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json(response({
      overrides: { kagoshima: [meet("kagoshima", "ANY", "40.00", 11, "県大会")] },
    }))));
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("40.00");
    await user.selectOptions(screen.getByLabelText("所属都道府県"), "23");
    expect((await screen.findByRole("button", { name: /全国\s*0大会/ })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /鹿児島\s*1大会/ })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(STANDARD_VIEW_PREFERENCES_STORAGE_KEY) ?? "{}").level).toBe("national");
  });

  it("refreshes online, removes a newly held time, and checks again on focus", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      const suspended: SearchMeetResult = { ...meet("national", "LCM", ""), items: [{ event_code: "FR_50", age: 11, time: null, status: "held" }] };
      const fetchMock = vi.fn<FetchMock>()
        .mockImplementationOnce(() => json(response({ overrides: { national: [meet("national", "LCM", "31.11")] } })))
        .mockImplementationOnce(() => json(response({ overrides: { national: [suspended] } })))
        .mockImplementationOnce(() => json(response({ overrides: { national: [meet("national", "LCM", "32.00")] } })));
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => { render(<Harness />); });
      expect(screen.getByText("31.11")).not.toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.queryByText("31.11")).toBeNull();
      expect(screen.getByText("訂正確認中の標準記録があります。")).not.toBeNull();
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByText("32.00")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes previously published values offline and fetches fresh data on reconnect", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const fetchMock = vi.fn<FetchMock>()
      .mockImplementationOnce(() => json(response({ overrides: { national: [meet("national", "LCM", "31.11")] } })))
      .mockImplementationOnce(() => json(response({ overrides: { national: [meet("national", "LCM", "32.00")] } })));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    await screen.findByText("31.11");
    await act(async () => {
      online.mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.queryByText("31.11")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("オフライン");
    await act(async () => {
      online.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText("32.00")).not.toBeNull();
  });

  it("keeps published values visible when weekly monitoring misses its deadline", async () => {
    const monitorHealth = resolveWeeklyHealth({
      latest: null, lastSuccessAt: "2026-11-29T22:40:00.000Z", lastSuccessWeek: "2026-11-30",
    }, true, new Date("2026-12-07T01:10:00.000Z"));
    vi.stubGlobal("fetch", vi.fn<FetchMock>(() => json({
      ...response({ overrides: { national: [meet("national", "LCM", "31.11")] } }),
      monitorHealth,
    })));
    render(<Harness />);
    expect(await screen.findByText("31.11")).not.toBeNull();
    expect(screen.getByText(/月曜10時までに今週の巡回が完了しませんでした/)).not.toBeNull();
  });
});
