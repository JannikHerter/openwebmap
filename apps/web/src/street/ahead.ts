import type { StreetPicture } from "@openwebmap/shared";

/**
 * The picture one would walk to next, fetched while one still looks at the current one, so the
 * tap shows it at once: a lookup at Panoramax takes 0.6–1.3 s, and only its answer says where
 * the picture is.
 *
 * Bounded, as most of it is for a tap that may never come: one at a time, and from the picture
 * one stands in at most `MAX_AHEAD` lookups (~1 kB each) and as many 360° pictures
 * (170–400 kB) are started, whichever way one turns. A failure counts too: it is never
 * retried, the tap asks again. Flat pictures are only looked up: their files are 0.3–1.5 MB.
 *
 * After a file or a sharp tile that was refused, no more files are fetched ahead until the viewer
 * is opened again: Panoramax refuses them when it gets many requests, all visitors' come from our
 * one address, and what it still gives belongs to the pictures one looks at. The lookups go on,
 * they are another server's.
 */
const MAX_AHEAD = 2;

/** A picture whose file took longer than this to show came over a slow connection. */
const SLOW_MS = 3000;

export interface Standing {
  /** The picture one stands in. */
  from: string;
  /** The picture to walk to from here the way one walks or looks: where it is looked up. */
  url: string | undefined;
  /** The current picture is drawn and the view rests: only then something is started. */
  still: boolean;
  /** The sharp tiles in view are here: they go before the next picture's file. */
  sharp: boolean;
  /** One of them was refused. */
  refused: boolean;
}

interface Entry {
  url: string;
  abort: AbortController;
  data: Promise<StreetPicture | null>;
  /** The answer, once it is here. */
  found?: StreetPicture | null;
  /** The picture's file was asked for: stops it. */
  file?: AbortController;
  /** The lookup or the picture's file is on its way. */
  looking: boolean;
  loading: boolean;
}

export class PictureAhead {
  private from: string | undefined;
  private entries: Entry[] = [];
  private standing: Standing | undefined;
  /** The picture stepped to: its file may still be on its way. */
  private taken: Entry | undefined;
  private files = 0;
  private lookups = 0;
  private refused = false;
  private readonly lookUp: (url: string, signal: AbortSignal) => Promise<StreetPicture | null>;
  private readonly loadFile: (url: string, signal: AbortSignal) => Promise<void>;

  constructor(
    lookUp: (url: string, signal: AbortSignal) => Promise<StreetPicture | null>,
    loadFile = fetchFile,
  ) {
    this.lookUp = lookUp;
    this.loadFile = loadFile;
  }

  /** Where one stands and looks now; undefined: nothing to fetch (a step, the page hidden). */
  update(standing: Standing | undefined): void {
    this.standing = standing;
    if (standing?.refused) this.refused = true;
    // another way, or a step somewhere else: what is on its way isn't needed
    for (const e of this.entries) if (e.url !== standing?.url) this.stop(e);
    if (!standing) return;
    if (standing.from !== this.from) {
      this.from = standing.from;
      this.entries = [];
      this.letGo();
      this.files = 0;
      this.lookups = 0;
    }
    const entry = this.entries.find((e) => e.url === standing.url);
    if (entry?.loading && !standing.sharp) this.stopFile(entry);
    if (!standing.still || !standing.url) return;
    if (entry) this.startFile(entry);
    else if (this.lookups < MAX_AHEAD) this.start(standing.url);
  }

  /**
   * The answer for a picture one steps to, if it was looked up (or is being): the step waits
   * for that request instead of making its own. `signal` then ends it.
   */
  take(url: string, signal: AbortSignal): Promise<StreetPicture | null> | undefined {
    this.letGo();
    const entry = this.entries.find((e) => e.url === url && !e.abort.signal.aborted);
    if (!entry) return undefined;
    // the step's from here on: the next `update` doesn't stop it. Its picture's file goes on
    // loading too, the viewer's own request for it joins that one
    this.entries = this.entries.filter((e) => e !== entry);
    this.taken = entry;
    signal.addEventListener("abort", () => entry.abort.abort());
    return entry.data;
  }

  /** The viewer closes: nothing is loaded any more. */
  close(): void {
    this.update(undefined);
    this.letGo();
  }

  private letGo(): void {
    if (this.taken?.loading) this.stopFile(this.taken);
    this.taken = undefined;
  }

  private start(url: string): void {
    this.lookups += 1;
    const abort = new AbortController();
    const entry: Entry = {
      url,
      abort,
      data: this.lookUp(url, abort.signal),
      looking: true,
      loading: false,
    };
    this.entries.push(entry);
    entry.data
      .then((found) => {
        entry.found = found;
        if (this.entries.includes(entry) && this.standing?.url === url) this.startFile(entry);
      })
      // stays silent: the step asks again
      .catch(() => {})
      .finally(() => {
        entry.looking = false;
      });
  }

  private startFile(entry: Entry): void {
    if (!this.standing?.still || !this.standing.sharp || entry.file || this.files >= MAX_AHEAD)
      return;
    if (!entry.found?.panorama || this.refused) return;
    this.files += 1;
    const file = new AbortController();
    entry.file = file;
    entry.loading = true;
    this.loadFile(entry.found.url, file.signal)
      .catch(() => {
        if (!file.signal.aborted) this.refused = true;
      })
      .finally(() => {
        if (entry.file === file) entry.loading = false;
      });
  }

  private stop(entry: Entry): void {
    if (entry.looking) entry.abort.abort();
    if (entry.loading) this.stopFile(entry);
  }

  private stopFile(entry: Entry): void {
    entry.loading = false;
    entry.file?.abort();
    entry.file = undefined;
  }
}

/** Into the browser's cache, where the viewer's own request for the picture finds it. */
async function fetchFile(url: string, signal: AbortSignal): Promise<void> {
  // `x-ahead`: while Panoramax refuses requests, the service doesn't ask it for this one
  const res = await fetch(url, { signal, priority: "low", headers: { "x-ahead": "1" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await res.arrayBuffer();
}

/**
 * Whether to fetch ahead over this connection: not when the browser asks to save data or
 * knows the connection as slow. Firefox and Safari don't say: there the time the current
 * picture took to show (`tookMs`) tells.
 */
export function mayFetchAhead(tookMs: number): boolean {
  const { connection, onLine } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  if (onLine === false || connection?.saveData) return false;
  return connection?.effectiveType ? connection.effectiveType === "4g" : tookMs < SLOW_MS;
}
