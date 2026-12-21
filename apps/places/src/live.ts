import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Relay for "share my live location". The browser encrypts every position with a key that
 * only travels in the link's #fragment, so this service stores ciphertext it can't read:
 * one latest blob per share, in memory only, gone when the share expires or is stopped.
 */
export const LIVE_DURATIONS_MIN = [15, 60, 240] as const;
const MAX_SHARES = 5000;
/** Base64url of a 12-byte AES-GCM IV, and a small encrypted JSON position. */
const IV = /^[A-Za-z0-9_-]{16}$/;
const DATA = /^[A-Za-z0-9_-]{16,1400}$/;
const MIN_UPDATE_GAP_MS = 2500;
/** A share that hasn't sent its first position by then was abandoned. */
const UNUSED_AFTER_MS = 3 * 60_000;
// Below both viewers' 15 s deadline, longer than the usual 10 s between positions.
const WAIT_MS = 12_000;
// Each wait holds a gateway connection to places, even for HTTP/2 viewers.
const MAX_WAITING = 128;
const MAX_WAITING_PER_SHARE = 16;

interface Share {
  tokenHash: Buffer;
  expiresAt: number;
  createdAt: number;
  version: string;
  waiting: Set<() => void>;
  updatedAt?: number;
  iv?: string;
  data?: string;
}

export interface LiveSnapshot {
  /** Omitted when the relay has no room for another waiting GET. */
  version?: string;
  iv?: string;
  data?: string;
  updatedAt?: string;
  expiresAt: string;
}

const hash = (token: string) => createHash("sha256").update(token).digest();
// Independent of the encrypted position, its time and the number of earlier updates.
const newVersion = () => randomBytes(9).toString("base64url");
const endsAt = (share: Share) =>
  share.updatedAt === undefined ? share.createdAt + UNUSED_AFTER_MS : share.expiresAt;

export type LiveResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 403 | 404 | 429 | 503 };

export class LiveShares {
  private readonly shares = new Map<string, Share>();
  private waiting = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  validDuration(minutes: number): boolean {
    return (LIVE_DURATIONS_MIN as readonly number[]).includes(minutes);
  }

  create(minutes: number): LiveResult<{ id: string; token: string; expiresAt: string }> {
    if (!this.validDuration(minutes)) return { ok: false, status: 400 };
    this.sweep();
    if (this.shares.size >= MAX_SHARES) return { ok: false, status: 503 };
    const id = randomBytes(12).toString("base64url");
    const token = randomBytes(24).toString("base64url");
    const now = this.now();
    const expiresAt = now + minutes * 60_000;
    this.shares.set(id, {
      tokenHash: hash(token),
      expiresAt,
      createdAt: now,
      version: newVersion(),
      waiting: new Set(),
    });
    return { ok: true, value: { id, token, expiresAt: new Date(expiresAt).toISOString() } };
  }

  private active(id: string): Share | undefined {
    const share = this.shares.get(id);
    if (share && endsAt(share) <= this.now()) {
      this.remove(id, share);
      return undefined;
    }
    return share;
  }

  private authorised(id: string, token: string | undefined): LiveResult<Share> {
    const share = this.active(id);
    if (!share) return { ok: false, status: 404 };
    if (!token || !timingSafeEqual(hash(token), share.tokenHash)) return { ok: false, status: 403 };
    return { ok: true, value: share };
  }

  update(id: string, token: string | undefined, body: unknown): LiveResult<null> {
    const auth = this.authorised(id, token);
    if (!auth.ok) return auth;
    const { iv, data } = (body ?? {}) as { iv?: unknown; data?: unknown };
    if (typeof iv !== "string" || typeof data !== "string" || !IV.test(iv) || !DATA.test(data))
      return { ok: false, status: 400 };
    const share = auth.value;
    const now = this.now();
    if (share.updatedAt !== undefined && now - share.updatedAt < MIN_UPDATE_GAP_MS)
      return { ok: false, status: 429 };
    share.iv = iv;
    share.data = data;
    share.updatedAt = now;
    share.version = newVersion();
    for (const wake of share.waiting) wake();
    return { ok: true, value: null };
  }

  private hasRoom(share: Share): boolean {
    return this.waiting < MAX_WAITING && share.waiting.size < MAX_WAITING_PER_SHARE;
  }

  /** Check and subscribe synchronously. A change between two GETs needs no wait. */
  async waitForChange(id: string, after: string, signal: AbortSignal): Promise<void> {
    const share = this.active(id);
    if (!share || share.version !== after || signal.aborted || !this.hasRoom(share)) return;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
        share.waiting.delete(wake);
        this.waiting--;
        resolve();
      };
      // Node's timer and Date.now() can round to different milliseconds. Don't
      // return a quiet timeout just before expiry and make the viewer back off.
      const timer = setTimeout(wake, Math.min(WAIT_MS, endsAt(share) - this.now() + 1));
      share.waiting.add(wake);
      this.waiting++;
      signal.addEventListener("abort", wake);
    });
  }

  get(id: string): LiveSnapshot | undefined {
    const share = this.active(id);
    if (!share) return undefined;
    const snapshot: LiveSnapshot = { expiresAt: new Date(share.expiresAt).toISOString() };
    if (this.hasRoom(share)) snapshot.version = share.version;
    if (share.iv && share.data && share.updatedAt !== undefined) {
      snapshot.iv = share.iv;
      snapshot.data = share.data;
      snapshot.updatedAt = new Date(share.updatedAt).toISOString();
    }
    return snapshot;
  }

  stop(id: string, token: string | undefined): LiveResult<null> {
    const auth = this.authorised(id, token);
    if (!auth.ok) return auth;
    this.remove(id, auth.value);
    return { ok: true, value: null };
  }

  private remove(id: string, share: Share): void {
    this.shares.delete(id);
    for (const wake of share.waiting) wake();
  }

  /** Expired shares, and shares that never sent a position (they only take up room). */
  sweep(): void {
    const now = this.now();
    for (const [id, share] of this.shares) {
      if (endsAt(share) <= now) this.remove(id, share);
    }
  }
}
