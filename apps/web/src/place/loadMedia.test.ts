import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMedia, MEDIA_RETRY_MS } from "./loadMedia.ts";

const early = () => Response.json({ photos: [{ url: "a" }] }, { status: 202 });
const full = () => Response.json({ photos: [{ url: "a" }, { url: "b" }] });

describe("loadMedia", () => {
  const fetched = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetched.mockReset();
    vi.stubGlobal("fetch", fetched);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** How many photos each answer showed, and the way to close the card. */
  const open = () => {
    const shown: number[] = [];
    const card = new AbortController();
    const done = loadMedia("/media", card.signal, (m) => shown.push(m.photos.length)).catch(
      () => {},
    );
    return { shown, card, done };
  };

  it.each([
    ["503", () => Promise.resolve(new Response("{}", { status: 503 }))],
    ["429", () => Promise.resolve(new Response("{}", { status: 429 }))],
    ["a lost connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("asks once more for the rest after %s", async (_, failure) => {
    fetched
      .mockResolvedValueOnce(early())
      .mockImplementationOnce(failure)
      .mockResolvedValueOnce(full());
    const { shown, done } = open();
    await vi.advanceTimersByTimeAsync(MEDIA_RETRY_MS - 1);
    expect(shown).toEqual([1]);
    expect(fetched).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(shown).toEqual([1, 2]);
    expect(fetched.mock.calls.map(([, init]) => init?.headers)).toEqual([
      { Prefer: "respond-async" },
      undefined,
      undefined,
    ]);
  });

  it("keeps the first photo and stops after the second failure", async () => {
    fetched
      .mockResolvedValueOnce(early())
      .mockImplementation(async () => new Response("{}", { status: 503 }));
    const { shown, done } = open();
    await vi.runAllTimersAsync();
    await done;
    expect(shown).toEqual([1]);
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("doesn't ask again for a card closed during the pause", async () => {
    fetched
      .mockResolvedValueOnce(early())
      .mockResolvedValueOnce(new Response("{}", { status: 503 }));
    const { card, done } = open();
    await vi.advanceTimersByTimeAsync(MEDIA_RETRY_MS / 2);
    card.abort();
    await vi.runAllTimersAsync();
    await done;
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("asks once when the first answer is the full one, or failed", async () => {
    fetched.mockResolvedValueOnce(full());
    const complete = open();
    await complete.done;
    expect(complete.shown).toEqual([2]);
    fetched.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    await open().done;
    expect(vi.getTimerCount()).toBe(0);
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});
