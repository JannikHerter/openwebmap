import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptPosition, newKey } from "./crypto.ts";
import { watchLive } from "./viewer.ts";

const id = "AbCdEfGhIjKlMnOp";
const path = `/api/places/v1/live/${id}`;
const version = "waiting01234";
const waiting = () => Response.json({ version });
const ended = () => new Response(null, { status: 404 });

describe("live viewer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal("window", new EventTarget());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for the first fix and for stop, with only the relay version in the query", async () => {
    const { key, text } = await newKey();
    const position = { lat: 50.94, lon: 6.96, accuracy: 10, t: 1_795_000_000_000 };
    const blob = await encryptPosition(key, position);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(waiting())
      .mockResolvedValueOnce(Response.json({ ...blob, version: "updated01234" }))
      .mockResolvedValueOnce(ended());
    vi.stubGlobal("fetch", fetch);
    const shown = vi.fn();
    const fix = new Promise<void>((resolve) => {
      watchLive({ id, key: text }, (result) => {
        shown(result);
        if (result) resolve();
      });
    });
    await vi.advanceTimersByTimeAsync(0);
    await fix;
    await vi.advanceTimersByTimeAsync(0);
    expect(shown.mock.calls).toEqual([[undefined], [position], ["ended"]]);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      path,
      `${path}?after=${version}`,
      `${path}?after=updated01234`,
    ]);
    expect(fetch.mock.calls.every(([, options]) => options?.cache === "no-store")).toBe(true);
  });

  it("renews a quiet wait, retries a dropped wait once and backs off on failures and older relays", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(waiting())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(new Response(null, { status: 204 })), 12_000),
          ),
      )
      .mockRejectedValueOnce(new TypeError("lost connection"))
      .mockRejectedValueOnce(new TypeError("still offline"))
      .mockResolvedValueOnce(Response.json({ expiresAt: "2026-12-04T11:00:00Z" }))
      .mockResolvedValueOnce(ended());
    vi.stubGlobal("fetch", fetch);
    const shown = vi.fn();
    watchLive({ id, key: (await newKey()).text }, shown);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      path,
      `${path}?after=${version}`,
      `${path}?after=${version}`,
      `${path}?after=${version}`,
    ]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch.mock.calls.slice(4).map(([url]) => url)).toEqual([path, path]);
    expect(shown).toHaveBeenLastCalledWith("ended");
  });

  it("aborts when hidden or closed, ignores a late answer and restarts on visibility and reconnect", async () => {
    let late!: (res: Response) => void;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(waiting())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = resolve;
          }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(waiting())
      .mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetch);
    const shown = vi.fn();
    const close = watchLive({ id, key: (await newKey()).text }, shown);
    await vi.advanceTimersByTimeAsync(0);
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event("visibilitychange"));
    late(ended());
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).not.toHaveBeenCalledWith("ended");
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch.mock.calls.slice(2).map(([url]) => url)).toEqual([
      path,
      path,
      `${path}?after=${version}`,
    ]);
    close();
    expect(fetch.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});
