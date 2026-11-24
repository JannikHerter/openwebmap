import { distanceM } from "../lib/geo.ts";
import { encryptPosition, newKey } from "./crypto.ts";

/**
 * The one live-location share this tab can run. It keeps going while the app is open (the
 * browser stops GPS in the background, so the viewer sees "last updated" grow then).
 */
export interface LiveSession {
  id: string;
  url: string;
  expiresAt: number;
  status: "starting" | "live" | "no-location" | "ended";
  lastSentAt?: number;
}

const API = "/api/places/v1/live";
const SEND_EVERY_MS = 10_000;
const SEND_AFTER_M = 25;

let session: LiveSession | undefined;
let stopCurrent: (() => void) | undefined;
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

export async function startLive(minutes: number): Promise<void> {
  stopLive();
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ minutes }),
  });
  if (!res.ok) throw new Error(`live share: HTTP ${res.status}`);
  const { id, token, expiresAt } = (await res.json()) as {
    id: string;
    token: string;
    expiresAt: string;
  };
  const { key, text } = await newKey();
  const url = `${window.location.origin}/?live=${encodeURIComponent(id)}#k=${text}`;
  const ends = Date.parse(expiresAt);
  set({ id, url, expiresAt: ends, status: "starting" });

  let last: { lat: number; lon: number; at: number } | undefined;
  let sending = false;
  const send = async (pos: GeolocationPosition) => {
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    const now = Date.now();
    if (sending) return;
    if (
      last &&
      now - last.at < SEND_EVERY_MS &&
      distanceM([last.lon, last.lat], [lon, lat]) < SEND_AFTER_M
    )
      return;
    sending = true;
    try {
      const blob = await encryptPosition(key, {
        lat,
        lon,
        accuracy: Math.round(accuracy),
        t: pos.timestamp,
      });
      const put = await fetch(`${API}/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(blob),
      });
      if (put.status === 404) return finish("ended");
      if (put.ok) {
        last = { lat, lon, at: now };
        if (session?.id === id) set({ ...session, status: "live", lastSentAt: now });
      }
    } catch {
      // offline for a moment: the next fix tries again
    } finally {
      sending = false;
    }
  };

  const watch = navigator.geolocation?.watchPosition(
    (pos) => void send(pos),
    () => session?.id === id && set({ ...session, status: "no-location" }),
    { enableHighAccuracy: true, maximumAge: 5000 },
  );
  const timer = setTimeout(() => finish("ended"), Math.max(0, ends - Date.now()));

  function finish(status: "ended", tellServer = false) {
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    clearTimeout(timer);
    if (tellServer)
      void fetch(`${API}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      }).catch(() => {});
    if (session?.id === id)
      set(status === "ended" && tellServer ? undefined : { ...session, status });
    stopCurrent = undefined;
  }
  stopCurrent = () => finish("ended", true);
}

export function stopLive(): void {
  stopCurrent?.();
  set(undefined);
}
