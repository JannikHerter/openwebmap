import type { StreetPicture } from "@openwebmap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mayFetchAhead, PictureAhead, type Standing } from "./ahead.ts";

const picture = (id: string, panorama = true) =>
  ({ id, url: `/image/${id}.jpg`, panorama }) as StreetPicture;

function setup() {
  const lookups: Array<{
    url: string;
    signal: AbortSignal;
    answer: (p: StreetPicture | null) => Promise<void>;
    fail: () => Promise<void>;
  }> = [];
  const files: Array<{ url: string; signal: AbortSignal; fail: () => Promise<void> }> = [];
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const ahead = new PictureAhead(
    (url, signal) =>
      new Promise((resolve, reject) => {
        lookups.push({
          url,
          signal,
          answer: (p) => {
            resolve(p);
            return settle();
          },
          fail: () => {
            reject(new Error("down"));
            return settle();
          },
        });
      }),
    (url, signal) =>
      new Promise((_, reject) => {
        files.push({
          url,
          signal,
          fail: () => {
            reject(new Error("refused"));
            return settle();
          },
        });
      }),
  );
  const at = (more: Partial<Standing> = {}): Standing => ({
    from: "here",
    url: "/a",
    still: true,
    sharp: true,
    refused: false,
    ...more,
  });
  return { ahead, lookups, files, at };
}
const signal = () => new AbortController().signal;

describe("PictureAhead", () => {
  it("looks the next picture up once the view rests, and loads its file after the sharp tiles", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at({ still: false, sharp: false }));
    expect(lookups).toHaveLength(0);
    ahead.update(at({ sharp: false }));
    ahead.update(at({ sharp: false }));
    expect(lookups.map((l) => l.url)).toEqual(["/a"]);
    await lookups[0]?.answer(picture("a"));
    expect(files).toHaveLength(0);
    ahead.update(at());
    ahead.update(at());
    expect(files.map((f) => f.url)).toEqual(["/image/a.jpg"]);
  });

  it("only looks up a flat picture", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    await lookups[0]?.answer(picture("a", false));
    ahead.update(at());
    expect(files).toHaveLength(0);
    expect(await ahead.take("/a", signal())).toMatchObject({ id: "a" });
  });

  it("gives a step the lookup under way, which then only the step ends", async () => {
    const { ahead, lookups, at } = setup();
    ahead.update(at());
    const step = new AbortController();
    const found = ahead.take("/a", step.signal);
    ahead.update(undefined);
    expect(lookups[0]?.signal.aborted).toBe(false);
    await lookups[0]?.answer(picture("a"));
    expect(await found).toMatchObject({ id: "a" });
    expect(lookups).toHaveLength(1);
    // a step elsewhere makes its own request
    expect(ahead.take("/b", signal())).toBeUndefined();

    ahead.update(at({ from: "a", url: "/b" }));
    ahead.take("/b", step.signal);
    step.abort();
    expect(lookups[1]?.signal.aborted).toBe(true);
  });

  it("keeps loading the file of the picture stepped to, until the next step or the end", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    await lookups[0]?.answer(picture("a"));
    ahead.take("/a", signal());
    ahead.update(undefined);
    expect(files[0]).toMatchObject({ url: "/image/a.jpg", signal: { aborted: false } });
    ahead.close();
    expect(files[0]?.signal.aborted).toBe(true);
  });

  it("stops when one looks another way, and when the page is hidden or the viewer closes", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    ahead.update(at({ url: "/b", still: false }));
    expect(lookups[0]?.signal.aborted).toBe(true);
    // stopped: the step asks itself
    expect(ahead.take("/a", signal())).toBeUndefined();
    ahead.update(at({ url: "/b" }));
    await lookups[1]?.answer(picture("b"));
    expect(files[0]).toMatchObject({ url: "/image/b.jpg", signal: { aborted: false } });
    ahead.update(undefined);
    expect(files[0]?.signal.aborted).toBe(true);
  });

  it("lets the sharp tiles of a new view go first", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    await lookups[0]?.answer(picture("a"));
    // turning a little needs no tiles: it goes on
    ahead.update(at({ still: false }));
    expect(files[0]).toMatchObject({ url: "/image/a.jpg", signal: { aborted: false } });
    ahead.update(at({ sharp: false }));
    expect(files[0]?.signal.aborted).toBe(true);
    ahead.update(at());
    expect(files).toHaveLength(2);
    expect(files[1]).toMatchObject({ url: "/image/a.jpg", signal: { aborted: false } });
  });

  it("starts at most two lookups and two files from a picture, however one turns", async () => {
    const { ahead, lookups, files, at } = setup();
    for (const url of ["/a", "/b", "/c", "/a", "/b"]) {
      ahead.update(at({ url }));
      await lookups.at(-1)?.answer(picture(url));
      for (let i = 0; i < 4; i++) {
        ahead.update(at({ url, sharp: false }));
        ahead.update(at({ url }));
      }
    }
    expect(lookups.map((l) => l.url)).toEqual(["/a", "/b"]);
    expect(files).toHaveLength(2);
    // the next picture has its own two
    ahead.update(at({ from: "there", url: "/c" }));
    expect(lookups).toHaveLength(3);
  });

  it("never asks again after a failure, and leaves it to the step", async () => {
    const { ahead, lookups, at } = setup();
    ahead.update(at());
    await lookups[0]?.fail();
    for (let i = 0; i < 5; i++) ahead.update(at());
    expect(lookups).toHaveLength(1);
    await expect(ahead.take("/a", signal())).rejects.toThrow("down");
  });

  it("fetches no more files ahead once one was refused, but still looks pictures up", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    await lookups[0]?.answer(picture("a"));
    await files[0]?.fail();
    expect(await ahead.take("/a", signal())).toMatchObject({ id: "a" });
    ahead.update(at({ from: "a", url: "/b" }));
    await lookups[1]?.answer(picture("b"));
    ahead.update(at({ from: "a", url: "/b" }));
    expect(files).toHaveLength(1);
    expect(await ahead.take("/b", signal())).toMatchObject({ id: "b" });
  });

  it("fetches no more files ahead once a sharp tile was refused", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at({ sharp: false, refused: true }));
    await lookups[0]?.answer(picture("a"));
    // the tile came after all, and the next picture's tiles too
    ahead.update(at());
    ahead.update(at({ from: "a", url: "/b" }));
    await lookups[1]?.answer(picture("b"));
    ahead.update(at({ from: "a", url: "/b" }));
    expect(files).toHaveLength(0);
    expect(await ahead.take("/b", signal())).toMatchObject({ id: "b" });
  });

  it("passes on that a picture is missing", async () => {
    const { ahead, lookups, files, at } = setup();
    ahead.update(at());
    await lookups[0]?.answer(null);
    ahead.update(at());
    expect(files).toHaveLength(0);
    expect(await ahead.take("/a", signal())).toBeNull();
  });
});

describe("mayFetchAhead", () => {
  afterEach(() => vi.unstubAllGlobals());
  const online = (connection?: object) =>
    vi.stubGlobal("navigator", { onLine: true, ...(connection ? { connection } : {}) });

  it("fetches nothing with Save-Data, offline or on a slow connection", () => {
    online({ effectiveType: "4g" });
    expect(mayFetchAhead(400)).toBe(true);
    // slow to show for another reason
    expect(mayFetchAhead(5000)).toBe(true);
    online({ effectiveType: "4g", saveData: true });
    expect(mayFetchAhead(400)).toBe(false);
    online({ effectiveType: "3g" });
    expect(mayFetchAhead(400)).toBe(false);
    vi.stubGlobal("navigator", { onLine: false });
    expect(mayFetchAhead(400)).toBe(false);
  });

  it("goes by the current picture where the browser doesn't tell the connection", () => {
    online();
    expect(mayFetchAhead(400)).toBe(true);
    expect(mayFetchAhead(5000)).toBe(false);
  });
});
