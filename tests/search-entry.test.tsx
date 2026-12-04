import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HomeSearchMode } from "@/components/home-search-mode";
import { SearchForm } from "@/components/search-form";
import { AFFILIATION_STORAGE_KEY } from "@/lib/affiliation";
import { COMPARE_AGE_OPTIONS, formatCompareAgeLabel } from "@/lib/compare-age";
import { SEARCH_LAST_INPUT_STORAGE_KEY } from "@/lib/last-search-input";

const LEGACY_HISTORY_KEY = "search_history_v1";

const router = { push: vi.fn(), replace: vi.fn() };

vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  router.push.mockReset();
  router.replace.mockReset();
  window.history.replaceState({}, "", "/");
});

describe("search entry", () => {
  it("saves the first affiliation selection and restores it on return", async () => {
    const user = userEvent.setup();
    const initial = render(<SearchForm />);
    const selection = screen.getByLabelText("所属都道府県") as HTMLSelectElement;
    expect(selection.value).toBe("");
    await user.selectOptions(selection, "46");
    await user.click(screen.getByRole("button", { name: "検索する" }));
    expect(window.localStorage.getItem(AFFILIATION_STORAGE_KEY)).toBe("46");
    expect(router.push).toHaveBeenCalledOnce();
    initial.unmount();
    render(<SearchForm />);
    await waitFor(() => expect((screen.getByLabelText("所属都道府県") as HTMLSelectElement).value).toBe("46"));
  });
  it("starts with all ages, supports individual changes and restores all with one button", async () => {
    const user = userEvent.setup();
    render(<SearchForm />);

    expect(screen.getByRole("button", { name: "男子" }).getAttribute("aria-pressed")).toBe("true");
    for (const age of COMPARE_AGE_OPTIONS) {
      expect(screen.getByRole("button", { name: formatCompareAgeLabel(age) }).getAttribute("aria-pressed")).toBe("true");
    }
    expect((screen.getByRole("button", { name: "全選択" }) as HTMLButtonElement).disabled).toBe(true);
    for (const age of COMPARE_AGE_OPTIONS) {
      await user.click(screen.getByRole("button", { name: formatCompareAgeLabel(age) }));
    }

    await user.click(screen.getByRole("button", { name: "検索する" }));
    expect(screen.queryByText("年齢を1つ以上選択してください。")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "10歳" }));
    await user.click(screen.getByRole("button", { name: "12歳" }));
    expect(screen.getByRole("button", { name: "10歳" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "12歳" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "全選択" }));
    await user.click(screen.getByRole("button", { name: "検索する" }));
    expect(router.push).toHaveBeenCalledWith("/result?gender=M&targetAges=9%2C10%2C11%2C12%2C13%2C14%2C15%2C16%2C17");
  });

  it("offers only current search controls and saves conditions without a name or history", async () => {
    const user = userEvent.setup();
    render(<SearchForm />);

    expect(screen.queryByText("選手名・履歴")).toBeNull();
    expect(screen.getByText("表示について").closest("details")?.hasAttribute("open")).toBe(false);

    await user.click(screen.getByRole("button", { name: "女子" }));
    await user.click(screen.getByRole("button", { name: "13歳" }));
    await user.click(screen.getByRole("button", { name: "検索する" }));

    expect(router.push).toHaveBeenCalledWith("/result?gender=F&targetAges=9%2C10%2C11%2C12%2C14%2C15%2C16%2C17");
    expect(JSON.parse(window.localStorage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY) ?? "{}")).toEqual({
      gender: "F", course: "ANY", targetAges: [9, 10, 11, 12, 14, 15, 16, 17],
    });
    expect(window.localStorage.getItem(LEGACY_HISTORY_KEY)).toBeNull();
  });

  it("deletes legacy named history without using it when no current search was saved", async () => {
    window.localStorage.setItem(LEGACY_HISTORY_KEY, JSON.stringify([{
      playerName: "佐藤",
      gender: "F",
      course: "LCM",
      season: "2025",
      targetAges: [12],
      searchedAt: "2026-09-09T01:00:00.000Z",
    }]));
    render(<HomeSearchMode />);

    await waitFor(() => expect(window.localStorage.getItem(LEGACY_HISTORY_KEY)).toBeNull());
    expect(screen.getByRole("button", { name: "検索する" })).not.toBeNull();
    expect(screen.queryByText(/佐藤|選手名・履歴/)).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("keeps a legacy saved search's filters and removes its athlete name", async () => {
    window.localStorage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, JSON.stringify({
      playerName: "旧選手名",
      gender: "M",
      course: "SCM",
      season: "2025",
      compareAges: [12, 11, 12],
    }));
    render(<HomeSearchMode />);

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/result?gender=M&targetAges=11%2C12&course=SCM");
    });
    expect(JSON.parse(window.localStorage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY) ?? "{}")).toEqual({
      gender: "M", course: "SCM", targetAges: [11, 12],
    });
  });

  it("prefers explicit URL conditions and forwards only supported search filters", async () => {
    window.localStorage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, JSON.stringify({
      gender: "M",
      course: "LCM",
      targetAges: [11],
    }));
    window.history.replaceState({}, "", "/?gender=F&course=SCM&targetAges=12&playerName=old-name");
    render(<HomeSearchMode />);

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith("/result?gender=F&course=SCM&targetAges=12");
    });
  });

  it("removes an unreadable legacy entry without changing the saved affiliation", async () => {
    window.localStorage.setItem(SEARCH_LAST_INPUT_STORAGE_KEY, '{"playerName":"old-name","targetAges":');
    window.localStorage.setItem(AFFILIATION_STORAGE_KEY, "46");
    render(<HomeSearchMode />);

    await waitFor(() => expect(window.localStorage.getItem(SEARCH_LAST_INPUT_STORAGE_KEY)).toBeNull());
    await waitFor(() => expect((screen.getByLabelText("所属都道府県") as HTMLSelectElement).value).toBe("46"));
  });

  it("remains searchable when local storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    const user = userEvent.setup();
    render(<HomeSearchMode />);

    await user.click(screen.getByRole("button", { name: "14歳" }));
    await user.click(screen.getByRole("button", { name: "検索する" }));
    expect(router.push).toHaveBeenCalledWith("/result?gender=M&targetAges=9%2C10%2C11%2C12%2C13%2C15%2C16%2C17");
    vi.restoreAllMocks();
  });
});
