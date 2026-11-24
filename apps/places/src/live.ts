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

interface Share {
  tokenHash: Buffer;
  expiresAt: number;
  createdAt: number;
  updatedAt?: number;
  iv?: string;
  data?: string;
}

export interface LiveSnapshot {
  iv?: string;
  data?: string;
  updatedAt?: string;
  expiresAt: string;
}

const hash = (token: string) => createHash("sha256").update(token).digest();

export type LiveResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 403 | 404 | 429 | 503 };

export class LiveShares {
  private readonly shares = new Map<string, Share>();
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
    this.shares.set(id, { tokenHash: hash(token), expiresAt, createdAt: now });
    return { ok: true, value: { id, token, expiresAt: new Date(expiresAt).toISOString() } };
  }

  private authorised(id: string, token: string | undefined): LiveResult<Share> {
    const share = this.shares.get(id);
    if (!share || share.expiresAt <= this.now()) return { ok: false, status: 404 };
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
    return { ok: true, value: null };
  }

  get(id: string): LiveSnapshot | undefined {
    const share = this.shares.get(id);
    if (!share || share.expiresAt <= this.now()) return undefined;
    const snapshot: LiveSnapshot = { expiresAt: new Date(share.expiresAt).toISOString() };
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
    this.shares.delete(id);
    return { ok: true, value: null };
  }

  /** Expired shares, and shares that never sent a position (they only take up room). */
  sweep(): void {
    const now = this.now();
    for (const [id, share] of this.shares) {
      const unused = share.updatedAt === undefined && now - share.createdAt > UNUSED_AFTER_MS;
      if (share.expiresAt <= now || unused) this.shares.delete(id);
    }
  }
}
