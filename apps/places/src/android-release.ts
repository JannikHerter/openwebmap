/**
 * The newest Android app release on GitHub, for the web app's download button.
 *
 * GitHub's own `/releases/latest` link skips pre-releases (all app releases so far are
 * marked as one) and the APK's file name carries the version, so no fixed link points at the
 * newest APK. This looks it up in GitHub's API at most once an hour and redirects to it.
 */

/** The parts of a release in GitHub's REST API (GET /repos/{repo}/releases) we read. */
export interface GithubRelease {
  tag_name: string;
  draft: boolean;
  published_at: string | null;
  assets: Array<{ name: string; browser_download_url: string }>;
}

export interface ApkRelease {
  version: string;
  url: string;
}

const TAG_PREFIX = "android-v";

/** The APK of the most recently published `android-v*` release (pre-releases count). */
export function latestApk(releases: GithubRelease[]): ApkRelease | undefined {
  let best: { at: number; release: ApkRelease } | undefined;
  for (const r of releases) {
    if (r.draft || !r.tag_name.startsWith(TAG_PREFIX) || !r.published_at) continue;
    const apk = r.assets.find((a) => a.name.endsWith(".apk"));
    const at = Date.parse(r.published_at);
    if (!apk?.browser_download_url.startsWith("https://github.com/")) continue;
    if (best && at <= best.at) continue;
    best = {
      at,
      release: { version: r.tag_name.slice(TAG_PREFIX.length), url: apk.browser_download_url },
    };
  }
  return best?.release;
}

const HOUR = 3_600_000;
/** After a failed lookup, don't ask again for this long (unauthenticated: 60 requests/hour). */
const RETRY_MS = 5 * 60_000;
/**
 * Other releases of the repository (our MapLibre builds) can fill whole pages before the newest
 * app release. 100 per page is GitHub's maximum; the page limit protects the request quota.
 */
const PER_PAGE = 100;
const MAX_PAGES = 10;

export class AndroidReleases {
  private cached: { at: number; release: ApkRelease | undefined } | undefined;
  private failedAt = Number.NEGATIVE_INFINITY;
  private pending: Promise<ApkRelease | undefined> | undefined;

  private readonly repo: string;
  private readonly userAgent: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  /** `repo` is the GitHub repository, `owner/name`. */
  constructor(repo: string, userAgent: string, fetchFn: typeof fetch = fetch, now = Date.now) {
    this.repo = repo;
    this.userAgent = userAgent;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  /** The releases page, for when no APK is known: only releases whose notes name an APK. */
  get releasesPage(): string {
    return `https://github.com/${this.repo}/releases?q=apk`;
  }

  /** The newest APK; the last known one while GitHub can't be reached or lists none. */
  async latest(): Promise<ApkRelease | undefined> {
    const now = this.now();
    if (this.cached && now - this.cached.at < HOUR) return this.cached.release;
    if (now - this.failedAt < RETRY_MS) return this.cached?.release;
    this.pending ??= this.fetchLatest().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async fetchLatest(): Promise<ApkRelease | undefined> {
    try {
      const release = (await this.findLatest()) ?? this.cached?.release;
      this.cached = { at: this.now(), release };
      return release;
    } catch (err) {
      console.warn(`android releases: ${(err as Error)?.message ?? String(err)}`);
      this.failedAt = this.now();
      return this.cached?.release;
    }
  }

  /** Reads the list (roughly newest first, not by publishing date) up to a page with an app. */
  private async findLatest(): Promise<ApkRelease | undefined> {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.fetchFn(
        `https://api.github.com/repos/${this.repo}/releases?per_page=${PER_PAGE}&page=${page}`,
        {
          headers: { "user-agent": this.userAgent, accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const release = latestApk((await res.json()) as GithubRelease[]);
      if (release || !res.headers.get("link")?.includes('rel="next"')) return release;
    }
    console.warn(`android releases: no app in the newest ${MAX_PAGES * PER_PAGE} releases`);
    return undefined;
  }
}
