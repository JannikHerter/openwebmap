import { createHash, randomBytes } from "node:crypto";

// Node-only helpers shared by the places and traffic services (not for the web app).

/** How often the limiters drop clients they no longer need (the privacy page promises it). */
export const SWEEP_MS = 60_000;
const MANY = 10_000;

/**
 * Whether clients on a loopback or private network are rate limited too: yes, unless
 * `RATE_LIMIT_PRIVATE_CLIENTS=0`, which a development machine sets (infra/.env): there every
 * e2e test of every worktree is one client, the Docker host's address, and tests failed on
 * 429s that other tests had caused. Never on a server: there a private client can be a whole
 * LAN, every IPv6 visitor (through Docker's userland proxy) or everyone behind a proxy the
 * gateway doesn't trust.
 */
export function limitsPrivateClients(env: Record<string, string | undefined> = process.env) {
  return env.RATE_LIMIT_PRIVATE_CLIENTS !== "0";
}

/**
 * Per-client token bucket: `burst` requests at once, then `perSecond`. Clients are kept as
 * short salted hashes, never as addresses, and forgotten once their bucket is full again
 * (within `SWEEP_MS` of that, also when no more requests come; public/datenschutz.html).
 * Clients on a private network pass without a bucket when `privateClients` is false
 * (`limitsPrivateClients`).
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  /** Beyond so many clients it doesn't wait for the timer. */
  private sweepAt = MANY;
  private readonly salt = randomBytes(16).toString("hex");
  private readonly burst: number;
  private readonly perSecond: number;
  private readonly privateClients: boolean;

  constructor(burst: number, perSecond: number, privateClients = limitsPrivateClients()) {
    this.burst = burst;
    this.perSecond = perSecond;
    this.privateClients = privateClients;
    // (unref: the timer doesn't keep the process, or a test, alive)
    setInterval(() => this.sweep(Date.now()), SWEEP_MS).unref();
  }

  /** How many clients it remembers (tests). */
  get size(): number {
    return this.buckets.size;
  }

  /** `client` as `clientKey` gives it. `amount`: what the request costs, all of it or nothing. */
  take(client: string, now = Date.now(), amount = 1): boolean {
    if (!this.privateClients && isPrivateAddress(client)) return true;
    const key = this.keyOf(client);
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    const tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSecond);
    if (tokens < amount) {
      this.buckets.set(key, { tokens, at: now });
      return false;
    }
    this.buckets.set(key, { tokens: tokens - amount, at: now });
    if (this.buckets.size > this.sweepAt) {
      this.sweep(now);
      // not again with the next request: many clients with a use of their own would each pay
      // for a look at all the others
      this.sweepAt = Math.max(MANY, 2 * this.buckets.size);
    }
    return true;
  }

  /** Gives back what `take` took, when the request came to nothing. */
  give(client: string, amount: number) {
    const b = this.buckets.get(this.keyOf(client));
    if (b) b.tokens = Math.min(this.burst, b.tokens + amount);
  }

  private keyOf(client: string): string {
    return createHash("sha256").update(`${this.salt}:${client}`).digest("hex").slice(0, 16);
  }

  sweep(now: number) {
    for (const [key, b] of this.buckets)
      if (b.tokens + ((now - b.at) / 1000) * this.perSecond >= this.burst) this.buckets.delete(key);
  }
}

export function isPrivateAddress(address: string): boolean {
  const a = address.replace(/^::ffff:/, "");
  return (
    /^(127\.|10\.|192\.168\.|169\.254\.)/.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    a === "::1" ||
    /^f[cd][0-9a-f]{2}:/i.test(a) ||
    /^fe80:/i.test(a)
  );
}

/**
 * The client for rate limits: `X-Client-IP`, which our gateway sets from the connecting
 * address (or a trusted proxy's view of it) and overwrites whatever a client sends. Believed
 * only from the gateway's network. IPv6 clients get a whole /64, so one host can't dodge the
 * limit by rotating addresses. (Not X-Forwarded-For: its first entry is whatever the client
 * wrote, and Cloudflare appends to it.) Without the header, a client on the local or private
 * network is its own address (a dev server's proxy straight to the service).
 */
export function clientKey(clientIp: string | undefined, remote?: string): string {
  // only our gateway (local or private network) may say who the client is
  const fromGateway = remote === undefined || isPrivateAddress(remote);
  const ip = ((fromGateway ? clientIp?.trim() || remote : remote) || "unknown").replace(
    /^::ffff:(?=\d+\.)/i,
    "",
  );
  if (ip === "::1" || !ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
