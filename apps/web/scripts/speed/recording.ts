import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Http2ServerRequest } from "node:http2";
import { join } from "node:path";
import { type Answer, askUpstream, publicWrite, requestBody, requestKey } from "../gateway.ts";

export const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

const DAY = 86400_000;

/** The map data changed since the recording began: its answers no longer fit together. */
export class StaleRecording extends Error {}

/**
 * The backend's answers, kept on disk for a day and shared by all worktrees: every build asks
 * the same backend at the same moment. A request that isn't in it goes to the upstream once.
 */
export class Recording {
  readonly id: string;
  /** when it began: the simulated page's date */
  readonly epoch: number;
  /** what was asked for since the last `begin`: request → hash of the answer */
  used: Record<string, string> = {};
  /** requests that weren't in the recording */
  fetched = 0;
  private readonly dir: string;
  private readonly upstream: string;
  private stale = false;

  constructor(dir: string, upstream: string) {
    this.dir = dir;
    this.upstream = upstream;
    this.epoch = Number(readFileSync(join(dir, "epoch"), "utf8"));
    this.id = `${this.epoch}`;
  }

  /** Today's recording of this upstream, or a new one. */
  static open(root: string, upstream: string, renew = false): Recording {
    // (compressed answers: older checkouts share this folder and record unpacked ones)
    const parent = join(root, sha(`${upstream} compressed`).slice(0, 12));
    mkdirSync(parent, { recursive: true });
    const now = Date.now();
    const kept = readdirSync(parent)
      .filter((name) => existsSync(join(parent, name, "epoch")))
      .sort((a, b) => Number(b) - Number(a));
    // another run may still read an expired one: gone a day later
    for (const name of kept)
      if (now - Number(name) > 2 * DAY)
        rmSync(join(parent, name), { recursive: true, force: true });
    const latest = kept[0];
    if (!renew && latest && now - Number(latest) < DAY)
      return new Recording(join(parent, latest), upstream);
    const dir = join(parent, `${now}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "epoch"), `${now}`);
    return new Recording(dir, upstream);
  }

  begin() {
    this.used = {};
    this.fetched = 0;
  }

  /** Throws when an answer didn't fit to the others. */
  check() {
    if (this.stale) throw new StaleRecording("the map data changed since the recording began");
  }

  /** Whether the recording would still answer these requests the same. */
  holds(used: Record<string, string>): boolean {
    return Object.entries(used).every(([key, hash]) => {
      const answer = this.read(key);
      return answer && sha(answer.body) === hash;
    });
  }

  async answer(req: Http2ServerRequest): Promise<Answer> {
    if (publicWrite(req))
      return { status: 404, headers: {}, body: Buffer.from("not sent upstream") };
    const payload = await requestBody(req);
    const key = requestKey(req, payload);
    let answer = this.read(key);
    if (!answer) {
      this.fetched++;
      answer = await askUpstream(this.upstream, req, payload);
      // a rate limit or a failing service is no answer to replay
      if (answer.status === 429 || answer.status >= 500)
        throw new Error(
          `${this.upstream} answered ${answer.status} to ${key}: is that service running? (or --upstream=https://openwebmap.org)`,
        );
      if (req.url.startsWith("/tiles/")) this.sameVersion(req.url.split("?")[0] ?? "", answer);
      if (!this.stale) this.write(key, answer);
      // another worktree may have recorded it in the meantime: the first answer counts
      answer = this.read(key) ?? answer;
    }
    this.used[key] = sha(answer.body);
    return answer;
  }

  /** Ranges of an archive are only worth something next to ranges of the same version. */
  private sameVersion(path: string, answer: Answer) {
    const version = answer.headers.etag ?? "";
    this.write(`version ${path}`, { status: 200, headers: {}, body: Buffer.from(version) });
    if (this.read(`version ${path}`)?.body.toString() !== version) this.stale = true;
  }

  private read(key: string): Answer | undefined {
    const file = join(this.dir, sha(key));
    if (!statSync(file, { throwIfNoEntry: false })) return;
    const data = readFileSync(file);
    const end = data.indexOf(10);
    const { status, headers } = JSON.parse(data.subarray(0, end).toString());
    return { status, headers, body: data.subarray(end + 1) };
  }

  /** Never replaces an answer: `link` fails when the file exists. */
  private write(key: string, { status, headers, body }: Answer) {
    const file = join(this.dir, sha(key));
    const part = `${file}.${process.pid}`;
    writeFileSync(
      part,
      Buffer.concat([Buffer.from(`${JSON.stringify({ key, status, headers })}\n`), body]),
    );
    try {
      linkSync(part, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    rmSync(part);
  }
}
