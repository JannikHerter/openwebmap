import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardHashWrites, type MapHash } from "./hashGuard.ts";

/** A map with MapLibre's hash handler, reduced to the URL's `map=` and the map's view. */
function fakeMap(url: string) {
  const state = { url, view: url };
  type Listener = (event: { type: string }) => void;
  const listeners = new Set<Listener>();
  const hash: MapHash = {
    _updateHash: () => startup,
    _updateHashUnthrottled: () => {
      state.url = state.view;
    },
    _getCurrentHash: () => state.url.split("/"),
    _isValidHash: (h) => h.length >= 3 && h.every((v) => v !== "" && !Number.isNaN(Number(v))),
  };
  // MapLibre's constructor already queued a write (jumpTo, then resize).
  const startup = setTimeout(hash._updateHashUnthrottled, 300);
  listeners.add(hash._updateHash);
  const map = {
    _hash: hash,
    on: (_: "moveend", fn: Listener) => listeners.add(fn),
    off: (_: "moveend", fn: Listener) => listeners.delete(fn),
  };
  const moveTo = (view: string) => {
    state.view = view;
    for (const fn of listeners) fn({ type: "moveend" });
  };
  return { map: map as unknown as MapLibreMap, hash, state, listeners, moveTo };
}

const HAMBURG = "12/53.5503/9.9937";
const AACHEN = "12/50.7753/6.0839";

describe("guardHashWrites", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the initial view adjusted by the map's bounds on resize", () => {
    const { map, state } = fakeMap("6/51.3/8.6");
    state.view = "6/51.3/9.41";
    guardHashWrites(map);
    vi.advanceTimersByTime(300);
    expect(state.url).toBe(state.view);
  });

  it("writes the view after a move, the last of quick ones 300 ms later", () => {
    const { map, state, listeners, moveTo } = fakeMap(HAMBURG);
    guardHashWrites(map);
    expect(listeners.size).toBe(1);
    moveTo("12/53.6/10");
    expect(state.url).toBe("12/53.6/10");
    moveTo("12/53.7/10");
    expect(state.url).toBe("12/53.6/10");
    vi.advanceTimersByTime(300);
    expect(state.url).toBe("12/53.7/10");
  });

  it("leaves a link's view in the URL for its hashchange: the delayed write", () => {
    const { map, state, moveTo } = fakeMap(HAMBURG);
    guardHashWrites(map);
    moveTo("12/53.5504/9.9937");
    moveTo(HAMBURG); // a second move: written 300 ms later
    state.url = AACHEN; // a link opened in the tab, its hashchange not handled yet
    vi.advanceTimersByTime(300);
    expect(state.url).toBe(AACHEN);
    // its hashchange moves the map there, and the next move is written again
    moveTo(AACHEN);
    moveTo("12/50.8/6.1");
    vi.advanceTimersByTime(300);
    expect(state.url).toBe("12/50.8/6.1");
  });

  it("leaves a link's view in the URL for its hashchange: a move ending meanwhile", () => {
    const { map, state, moveTo } = fakeMap(HAMBURG);
    guardHashWrites(map);
    state.url = AACHEN;
    moveTo("12/53.6/10");
    expect(state.url).toBe(AACHEN);
  });

  it("cancels the startup and guarded writes while watching a live location, then resumes", () => {
    const { map, hash, state, listeners, moveTo } = fakeMap(HAMBURG);
    guardHashWrites(map);
    moveTo(HAMBURG);
    moveTo("12/53.7/10");
    // Hash.remove() disconnects the listener and clears the timer it returns.
    listeners.delete(hash._updateHash);
    clearTimeout(hash._updateHash() ?? undefined);
    state.url = "";
    moveTo(AACHEN);
    vi.advanceTimersByTime(600);
    expect(state.url).toBe("");
    listeners.add(hash._updateHash);
    moveTo(AACHEN);
    expect(state.url).toBe(AACHEN);
  });

  it("leaves a map without the hash handler as it is", () => {
    const listeners = new Set<() => void>();
    const map = { on: (_: string, fn: () => void) => listeners.add(fn), off: vi.fn() };
    guardHashWrites(map as unknown as MapLibreMap);
    expect(listeners.size).toBe(0);
  });
});
