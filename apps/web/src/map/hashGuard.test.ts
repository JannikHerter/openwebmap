import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardHashWrites, type MapHash } from "./hashGuard.ts";

/** A map with MapLibre's hash handler, reduced to the URL's `map=` and the map's view. */
function fakeMap(url: string) {
  const state = { url, view: url };
  const listeners = new Set<() => void>();
  const hash: MapHash = {
    _updateHash: () => null,
    _updateHashUnthrottled: () => {
      state.url = state.view;
    },
    _getCurrentHash: () => state.url.split("/"),
    _isValidHash: (h) => h.length >= 3 && h.every((v) => v !== "" && !Number.isNaN(Number(v))),
  };
  listeners.add(hash._updateHash);
  const map = {
    _hash: hash,
    on: (_: "moveend", fn: () => void) => listeners.add(fn),
    off: (_: "moveend", fn: () => void) => listeners.delete(fn),
  };
  const moveTo = (view: string) => {
    state.view = view;
    for (const fn of listeners) fn();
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

  it("writes over what isn't a view (the hash taken out while watching a live location)", () => {
    const { map, state, moveTo } = fakeMap(HAMBURG);
    guardHashWrites(map);
    state.url = "";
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
