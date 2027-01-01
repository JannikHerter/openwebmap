import { distanceM } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { encryptPosition, importKey, newKey } from "./crypto.ts";

/**
 * The one live-location share this tab can run. It keeps going while the app is open (the
 * browser stops GPS in the background, so the viewer sees "last updated" grow then), and a
 * reload of the tab picks it up again, so it can still be stopped.
 */
export interface LiveSession {
  id: string;
  url: string;
  expiresAt: number;
  /** "stopping": GPS is off, the relay hasn't confirmed the deletion yet (it's retried). */
  status: "starting" | "live" | "no-location" | "stopping" | "ended";
  lastSentAt?: number;
}

interface Stored {
  id: string;
  token: string;
  key: string;
  expiresAt: number;
}

const API = "/api/places/v1/live";
const STORE_KEY = "owm:live-share";
/** Shares the user stopped whose deletion the relay hasn't confirmed: retried until it has. */
const REVOKE_KEY = "owm:live-revoke";
const REVOKE_RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** Leave some margin above the relay's 2.5 s minimum (ADR 0009) for timer rounding. */
const UPDATE_GAP_MS = 3000;
const SEND_EVERY_MS = 10_000;
const SEND_AFTER_M = 25;
const FIRST_FIX_MAX_AGE_MS = 30_000;

let session: LiveSession | undefined;
/** How often a share that isn't moving says "still here". */
const STILL_RESEND_MS = 60_000;
let stopCurrent: (() => void) | undefined;
/** Bumped by every start and stop: a slower, older start must not take over. */
let generation = 0;
const listeners = new Set<() => void>();

function set(next: LiveSession | undefined) {
  session = next;
  for (const listener of listeners) listener();
}

export function subscribeLive(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function currentLive(): LiveSession | undefined {
  return session;
}

function remember(stored: Stored | undefined) {
  try {
    if (stored) sessionStorage.setItem(STORE_KEY, JSON.stringify(stored));
    else sessionStorage.removeItem(STORE_KEY);
  } catch {
    // storage blocked: a reload ends the share on this side (the relay expires it)
  }
}

/** Forgets the stored share only if it is this one (a newer share may have replaced it). */
function forgetIfMine(id: string) {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (raw && (JSON.parse(raw) as { id?: string }).id !== id) return;
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    // storage blocked: a reload ends the share on this side (the relay expires it)
  }
}

interface Revocation {
  id: string;
  token: string;
  expiresAt: number;
}

function pendingRevocations(): Revocation[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(REVOKE_KEY) ?? "[]") as Revocation[];
    return list.filter((r) => r.expiresAt > Date.now());
  } catch {
    return [];
  }
}

function storeRevocations(list: Revocation[]) {
  try {
    if (list.length) sessionStorage.setItem(REVOKE_KEY, JSON.stringify(list));
    else sessionStorage.removeItem(REVOKE_KEY);
  } catch {
    // storage blocked: the retries below still run while the tab is open
  }
}

/**
 * Deletes the share on the relay, retrying until it confirms (or the share has expired by
 * itself). Until then the token is kept, also across a reload: a stop that silently failed
 * would leave the last position readable for whoever has the link.
 */
function stopOnServer(id: string, token: string, expiresAt: number): Promise<void> {
  const others = pendingRevocations().filter((r) => r.id !== id);
  storeRevocations([...others, { id, token, expiresAt }]);
  return new Promise((resolve) => {
    let attempt = 0;
    const done = () => {
      storeRevocations(pendingRevocations().filter((r) => r.id !== id));
      resolve();
    };
    const tryOnce = async () => {
      if (Date.now() >= expiresAt) return done();
      try {
        const res = await fetch(`${API}/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
          keepalive: true,
          signal: withTimeout(),
        });
        // 404: gone already (expired, or an earlier try got through)
        if (res.ok || res.status === 404) return done();
      } catch {
        // offline: try again
      }
      const delay = REVOKE_RETRY_MS[Math.min(attempt++, REVOKE_RETRY_MS.length - 1)] ?? 60_000;
      setTimeout(() => void tryOnce(), delay);
    };
    void tryOnce();
  });
}

function run(stored: Stored, key: CryptoKey, initial?: GeolocationPosition) {
  const { id, token, expiresAt } = stored;
  const url = `${window.location.origin}/?live=${encodeURIComponent(id)}#k=${stored.key}`;
  set({ id, url, expiresAt, status: "starting" });
  remember(stored);

  let last: { lat: number; lon: number; at: number } | undefined;
  let lastPos: GeolocationPosition | undefined;
  let sending: AbortController | undefined;
  let gap: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const send = async (pos: GeolocationPosition, force = false) => {
    if (finished) return;
    lastPos = pos;
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    const now = Date.now();
    if (sending || gap !== undefined) return;
    if (
      !force &&
      last &&
      now - last.at < SEND_EVERY_MS &&
      distanceM([last.lon, last.lat], [lon, lat]) < SEND_AFTER_M
    )
      return;
    const request = new AbortController();
    sending = request;
    try {
      const blob = await encryptPosition(key, {
        lat,
        lon,
        accuracy: Math.round(accuracy),
        // a phone lying still gets no new fixes: then the last one, confirmed now
        t: force ? now : pos.timestamp,
      });
      if (request.signal.aborted) return;
      const put = await fetch(`${API}/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(blob),
        signal: withTimeout(request.signal),
      });
      if (request.signal.aborted) return;
      if (put.status === 404 || put.status === 403) return finish(false);
      if (put.ok) {
        last = { lat, lon, at: now };
        if (session?.id === id) set({ ...session, status: "live", lastSentAt: now });
      }
    } catch {
      // offline for a moment: the next fix tries again
    } finally {
      sending = undefined;
      // The upload itself may have been slow. Count from the reply, then check only
      // the newest fix against the usual time and distance limits.
      if (!finished) {
        gap = setTimeout(() => {
          gap = undefined;
          if (lastPos && lastPos !== pos) void send(lastPos);
        }, UPDATE_GAP_MS);
      }
    }
  };

  const watch = navigator.geolocation?.watchPosition(
    (pos) => void send(pos),
    () => {
      if (finished) return;
      // Silence can mean standing still. After an error only a new fix can confirm the position.
      lastPos = undefined;
      last = undefined;
      sending?.abort();
      if (session?.id === id) set({ ...session, status: "no-location" });
    },
    { enableHighAccuracy: true, maximumAge: 5000 },
  );
  const timer = setTimeout(() => finish(false), Math.max(0, expiresAt - Date.now()));
  // not moving: no callbacks, and the viewer would see "updated 20 min ago" on a live share
  const keepAlive = setInterval(() => {
    if (lastPos && (!last || Date.now() - last.at >= STILL_RESEND_MS)) void send(lastPos, true);
  }, STILL_RESEND_MS);

  function finish(byUser: boolean) {
    if (finished) return;
    finished = true;
    sending?.abort();
    clearTimeout(gap);
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    clearTimeout(timer);
    clearInterval(keepAlive);
    // only this share's own state: a newer one may already be running
    forgetIfMine(id);
    if (stopCurrent === stop) stopCurrent = undefined;
    if (!byUser) {
      if (session?.id === id) set({ ...session, status: "ended" });
      return;
    }
    if (session?.id === id) set({ ...session, status: "stopping" });
    void stopOnServer(id, token, expiresAt).then(() => {
      if (session?.id === id) set(undefined);
    });
  }
  const stop = () => finish(true);
  stopCurrent = stop;
  // A stationary device may not repeat the fix for the watch. The relay request
  // can take time, so only use it while it still meets the startup age limit.
  if (initial && Date.now() - initial.timestamp <= FIRST_FIX_MAX_AGE_MS) void send(initial);
}

/** Thrown when there is no position to share (not allowed, or no fix). */
export class NoLocationError extends Error {
  override name = "NoLocationError";
}

function firstFix(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new NoLocationError("no geolocation"));
    navigator.geolocation.getCurrentPosition(
      resolve,
      () => reject(new NoLocationError("no position")),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: FIRST_FIX_MAX_AGE_MS },
    );
  });
}

export async function startLive(minutes: number): Promise<void> {
  stopLive();
  const mine = ++generation;
  // a share with nothing to show helps no one: there must be a position first
  const initial = await firstFix();
  if (mine !== generation) return;
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ minutes }),
    signal: withTimeout(),
  });
  if (!res.ok) throw new Error(`live share: HTTP ${res.status}`);
  const { id, token, expiresAt } = (await res.json()) as {
    id: string;
    token: string;
    expiresAt: string;
  };
  const { key, text } = await newKey();
  // stopped or started again while this one was being created: end it right away
  if (mine !== generation) return void stopOnServer(id, token, Date.parse(expiresAt));
  run({ id, token, key: text, expiresAt: Date.parse(expiresAt) }, key, initial);
}

export function stopLive(): void {
  generation += 1;
  if (stopCurrent) stopCurrent();
  else if (session?.status !== "stopping") set(undefined);
}

/** A share this tab started before a reload, and stops the relay hasn't confirmed yet. */
async function resume() {
  for (const r of pendingRevocations()) void stopOnServer(r.id, r.token, r.expiresAt);
  let stored: Stored | undefined;
  try {
    stored = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "null") ?? undefined;
  } catch {
    return;
  }
  if (!stored || stored.expiresAt <= Date.now()) return remember(undefined);
  const key = await importKey(stored.key, "encrypt");
  if (key && !session) run(stored, key);
}

if (typeof window !== "undefined" && "geolocation" in navigator) void resume();
