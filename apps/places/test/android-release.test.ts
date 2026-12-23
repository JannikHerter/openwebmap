import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AndroidReleases, type GithubRelease, latestApk } from "../src/android-release.ts";
import { createApp } from "../src/server.ts";

// GET /repos/JannikHerter/openwebmap/releases, trimmed to the fields we read
const RELEASES = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "github-releases.json"), "utf8"),
) as GithubRelease[];
const APK_010 =
  "https://github.com/JannikHerter/openwebmap/releases/download/android-v0.1.0/OpenWebMap-0.1.0.apk";

const release = (tag: string, published: string | null, draft = false): GithubRelease => ({
  tag_name: tag,
  draft,
  published_at: published,
  assets: [
    { name: "checksums.txt", browser_download_url: `https://github.com/x/y/${tag}/checksums.txt` },
    { name: `${tag}.apk`, browser_download_url: `https://github.com/x/y/${tag}.apk` },
  ],
});

describe("latestApk", () => {
  it("takes the APK of a pre-release", () => {
    expect(latestApk(RELEASES)).toEqual({ version: "0.1.0", url: APK_010 });
  });

  it("picks the newest published app release, not drafts or other tags", () => {
    const releases = [
      release("android-v0.3.0", null, true),
      release("geocoder-v2.0.0", "2026-12-20T00:00:00Z"),
      release("android-v0.1.0", "2026-12-05T00:00:00Z"),
      release("android-v0.2.0", "2026-12-10T00:00:00Z"),
    ];
    expect(latestApk(releases)).toEqual({
      version: "0.2.0",
      url: "https://github.com/x/y/android-v0.2.0.apk",
    });
    expect(latestApk([release("geocoder-v2.0.0", "2026-12-20T00:00:00Z")])).toBeUndefined();
  });
});

describe("AndroidReleases", () => {
  const github = () => {
    let calls = 0;
    let fail = false;
    const fetchFn = (async () => {
      calls++;
      if (fail) throw new Error("offline");
      return Response.json(RELEASES);
    }) as unknown as typeof fetch;
    return {
      fetchFn,
      calls: () => calls,
      setFail: (f: boolean) => {
        fail = f;
      },
    };
  };

  it("asks GitHub at most once an hour and keeps the last answer through outages", async () => {
    const gh = github();
    let now = 0;
    const releases = new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn, () => now);
    await Promise.all([releases.latest(), releases.latest()]);
    expect(gh.calls()).toBe(1);
    now = 30 * 60_000;
    expect((await releases.latest())?.url).toBe(APK_010);
    expect(gh.calls()).toBe(1);

    gh.setFail(true);
    now = 61 * 60_000;
    expect((await releases.latest())?.url).toBe(APK_010);
    expect(gh.calls()).toBe(2);
    // no retry right after a failure
    now += 60_000;
    await releases.latest();
    expect(gh.calls()).toBe(2);
  });

  /** Answers like GitHub: pages of the list, with a Link header to the next one. */
  const paged = (list: () => GithubRelease[]) => {
    const pages: number[] = [];
    const fetchFn = (async (url: string) => {
      const query = new URL(url).searchParams;
      const size = Number(query.get("per_page"));
      const page = Number(query.get("page") ?? 1);
      pages.push(page);
      const next = `<https://api.github.com/repositories/1/releases?page=${page + 1}>; rel="next"`;
      return Response.json(list().slice((page - 1) * size, page * size), {
        headers: page * size < list().length ? { link: next } : {},
      });
    }) as unknown as typeof fetch;
    return { fetchFn, pages };
  };
  const mapLibre = (count: number) =>
    Array.from({ length: count }, (_, i) => release(`maplibre-1-owm.${i}`, "2026-12-22T00:00:00Z"));

  it("finds the app behind pages of other releases, and reads no further", async () => {
    const list = [...mapLibre(250), ...RELEASES, ...mapLibre(200)];
    const gh = paged(() => list);
    const releases = new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn);
    expect((await releases.latest())?.url).toBe(APK_010);
    expect(gh.pages).toEqual([1, 2, 3]);
  });

  it("keeps the known app when GitHub lists none, and stops after 10 pages", async () => {
    let list = RELEASES;
    let now = 0;
    const gh = paged(() => list);
    const releases = new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn, () => now);
    await releases.latest();

    list = mapLibre(5);
    now += 61 * 60_000;
    expect((await releases.latest())?.url).toBe(APK_010);
    expect(gh.pages).toEqual([1, 1]);

    list = mapLibre(2000);
    now += 61 * 60_000;
    expect((await releases.latest())?.url).toBe(APK_010);
    expect(gh.pages).toHaveLength(12);
  });

  const appWith = (android: AndroidReleases) =>
    createApp({
      android,
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      fetchJson: async () => {
        throw new Error("unused");
      },
    });

  it("redirects to the APK, or to the releases page without one", async () => {
    const gh = github();
    const android = new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn);
    const app = appWith(android);
    const res = await app.request("/v1/android/latest");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(APK_010);

    gh.setFail(true);
    const offline = new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn);
    const app2 = appWith(offline);
    const res2 = await app2.request("/v1/android/latest");
    expect(res2.headers.get("location")).toBe(
      "https://github.com/JannikHerter/openwebmap/releases?q=apk",
    );
  });

  it("tells the app the newest version and its APK", async () => {
    const gh = github();
    const app = appWith(new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn));
    const res = await app.request("/v1/android/release");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: "0.1.0", url: APK_010 });

    gh.setFail(true);
    const offline = appWith(new AndroidReleases("JannikHerter/openwebmap", "test", gh.fetchFn));
    expect((await offline.request("/v1/android/release")).status).toBe(404);
  });
});
