import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CheerButton } from "@/components/cheer-button";

const today = "2026-12-04";
const cheeredDayKey = "standard_cheered_day_v1";
type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function status(canCheer: boolean, { hasIdentity = true, date = today, refreshAfterMs = 60_000 } = {}) {
  return Promise.resolve(Response.json({
    totalCount: hasIdentity && !canCheer ? 1 : 0, hasIdentity, canCheer, today: date, refreshAfterMs,
  }));
}

const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
function withLocks() {
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (_: string, run: () => unknown) => run() } });
}

afterEach(() => {
  if (locks) Object.defineProperty(navigator, "locks", locks);
  else Reflect.deleteProperty(navigator, "locks");
  vi.useRealTimers();
});

describe("cheer button", () => {
  it("sends one request for a double press and records a date only after confirmation", async () => {
    let complete!: (value: Response) => void;
    const fetch = vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(true))
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    vi.stubGlobal("fetch", fetch);
    render(<CheerButton />);

    const button = await screen.findByRole("button", { name: "頑張ろう" });
    act(() => { button.click(); button.click(); });
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
    expect(window.localStorage.getItem(cheeredDayKey)).toBeNull();
    await act(async () => { complete(await status(false)); });
    expect((screen.getByRole("button", { name: "今日は押しました" }) as HTMLButtonElement).disabled).toBe(true);
    expect(window.localStorage.getItem(cheeredDayKey)).toBe(today);
  });

  it("records the confirmed day even if the button unmounts during the request", async () => {
    let complete!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(true))
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; })));
    const rendered = render(<CheerButton />);
    fireEvent.click(await screen.findByRole("button", { name: "頑張ろう" }));
    rendered.unmount();
    await act(async () => { complete(await status(false)); });
    expect(window.localStorage.getItem(cheeredDayKey)).toBe(today);
  });

  it("updates a newly mounted button in the same page when a previous button's request completes", async () => {
    let complete!: (value: Response) => void;
    const fetch = vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(true))
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockImplementationOnce(() => status(true));
    vi.stubGlobal("fetch", fetch);

    const home = render(<CheerButton />);
    fireEvent.click(await screen.findByRole("button", { name: "頑張ろう" }));
    home.unmount();
    render(<CheerButton compact />);
    await screen.findByRole("button", { name: "頑張ろう" });

    await act(async () => { complete(await status(false)); });
    expect((screen.getByRole("button", { name: "今日は押しました" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("checks the server after an interrupted submission", async () => {
    const fetch = vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(true))
      .mockRejectedValueOnce(new TypeError("Network error"))
      .mockImplementationOnce(() => status(false));
    vi.stubGlobal("fetch", fetch);
    render(<CheerButton />);
    fireEvent.click(await screen.findByRole("button", { name: "頑張ろう" }));
    await screen.findByRole("button", { name: "今日は押しました" });
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "POST", "GET"]);
    expect(window.localStorage.getItem(cheeredDayKey)).toBe(today);
  });

  it("ignores an older eligible status after the same day's pressed status arrives", async () => {
    let resolveLate!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(true))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve; }))
      .mockImplementationOnce(() => status(false)));
    render(<CheerButton />);
    await screen.findByRole("button", { name: "頑張ろう" });
    fireEvent(window, new Event("focus"));
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await screen.findByRole("button", { name: "今日は押しました" });
    await act(async () => { resolveLate(await status(true)); });
    expect(screen.queryByRole("button", { name: "頑張ろう" })).toBeNull();
  });

  it("updates on the server's rollover timer even when the local clock differs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T19:00:00Z"));
    const fetch = vi.fn<FetchMock>()
      .mockImplementationOnce(() => status(false, { refreshAfterMs: 1000 }))
      .mockImplementationOnce(() => status(true, { date: "2026-12-05" }));
    vi.stubGlobal("fetch", fetch);
    await act(async () => { render(<CheerButton />); });
    expect(screen.getByRole("button", { name: "今日は押しました" })).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect((screen.getByRole("button", { name: "頑張ろう" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("blocks a fresh identity on the same day if the already confirmed cookie was lost", async () => {
    withLocks();
    window.localStorage.setItem(cheeredDayKey, today);
    const fetch = vi.fn<FetchMock>(() => status(false, { hasIdentity: false }));
    vi.stubGlobal("fetch", fetch);
    render(<CheerButton />);
    await screen.findByRole("button", { name: "今日は押しました" });
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET"]);
  });

  it("explains unavailable cookies or locking without implying a cheer was recorded", async () => {
    withLocks();
    const fetch = vi.fn<FetchMock>((_, options) => options?.method === "PUT"
      ? Promise.resolve(new Response(null, { status: 204 })) : status(false, { hasIdentity: false }));
    vi.stubGlobal("fetch", fetch);
    const mounted = render(<CheerButton />);
    await screen.findByText("Cookieを許可して、ページを再読み込みしてください。");
    expect((screen.getByRole("button", { name: "現在押せません" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET", "PUT", "GET"]);
    mounted.unmount();

    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    fetch.mockClear();
    render(<CheerButton />);
    await waitFor(() => expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(["GET"]));
    expect(await screen.findByText("初期設定には対応ブラウザーが必要です。ブラウザーを更新してお試しください。")).not.toBeNull();
    expect(window.localStorage.getItem(cheeredDayKey)).toBeNull();
  });
});
