import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSoftwareRenderer, litePixelRatio } from "./renderer.ts";
import { restingPixelRatio, sharpenAtRest } from "./software.ts";

describe("isSoftwareRenderer", () => {
  it("recognises CPU renderers", () => {
    for (const name of [
      "llvmpipe (LLVM 21.1.8, 256 bits)",
      "llvmpipe, or similar",
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
      "Microsoft Basic Render Driver",
    ])
      expect(isSoftwareRenderer(name), name).toBe(true);
  });

  it("accepts real graphics cards", () => {
    for (const name of [
      "NVIDIA GeForce RTX 3060/PCIe/SSE2",
      "ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Mesa Intel(R) UHD Graphics 630",
    ])
      expect(isSoftwareRenderer(name), name).toBe(false);
  });
});

describe("litePixelRatio", () => {
  it("follows the screen up to Full HD at normal DPI", () => {
    expect(litePixelRatio(1920, 1080, 1)).toBeUndefined();
    expect(litePixelRatio(1280, 720, 1)).toBeUndefined();
  });
  it("leaves zoomed-out browsers alone", () => {
    expect(litePixelRatio(1920, 1080, 0.5)).toBeUndefined();
  });
  it("turns off high-DPI", () => {
    expect(litePixelRatio(1280, 720, 2)).toBe(1);
  });
  it("draws large windows at about Full HD, but never below 75%", () => {
    expect(litePixelRatio(2560, 1440, 1)).toBeCloseTo(0.75, 2);
    expect(litePixelRatio(3840, 2160, 1)).toBe(0.75);
  });
});

describe("restingPixelRatio", () => {
  it("draws a 1440p window, or a scaled 1440p screen, with the screen's own pixels", () => {
    expect(restingPixelRatio(2560, 1440, 1)).toBe(1);
    expect(restingPixelRatio(2048, 1152, 1.25)).toBe(1.25);
    expect(restingPixelRatio(1280, 720, 2)).toBe(2);
  });
  it("limits larger screens, but never below one pixel per CSS pixel", () => {
    expect(restingPixelRatio(1920, 1080, 2)).toBeCloseTo(1.33, 2);
    expect(restingPixelRatio(3840, 2160, 1)).toBe(1);
  });
  it("leaves zoomed-out browsers alone", () => {
    expect(restingPixelRatio(2560, 1440, 0.5)).toBe(0.5);
  });
});

describe("sharpenAtRest", () => {
  /** The parts of MapLibre it uses; `frame` draws one if it was asked for. */
  function fakeMap() {
    const listeners = new Map<string, Set<() => void>>();
    let frames: (() => void)[] = [];
    const map = {
      moving: false,
      resizes: 0,
      size: { clientWidth: 2560, clientHeight: 1440 },
      _overridePixelRatio: 0.75 as number | null,
      _resizeInternal() {
        map.resizes++;
      },
      _requestRenderFrame: (callback: () => void) => frames.push(callback),
      getPixelRatio: () => map._overridePixelRatio ?? window.devicePixelRatio,
      getContainer: () => map.size,
      isMoving: () => map.moving,
      on: (type: string, listener: () => void) => {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
      },
      off: (type: string, listener: () => void) => listeners.get(type)?.delete(listener),
      fire(type: string) {
        for (const listener of listeners.get(type) ?? []) listener();
      },
      /** How many draws were asked for. */
      frame() {
        const due = frames;
        frames = [];
        for (const callback of due) callback();
        return due.length;
      },
      start() {
        map.moving = true;
        map.fire("movestart");
      },
      end() {
        map.moving = false;
        map.fire("moveend");
      },
    };
    return map;
  }
  const attach = (map: ReturnType<typeof fakeMap>) => sharpenAtRest(map as unknown as MapLibreMap);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { devicePixelRatio: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is sharp at rest and coarse while moving", () => {
    const map = fakeMap();
    attach(map);
    map.fire("idle");
    vi.runAllTimers();
    map.frame();
    expect(map.getPixelRatio()).toBe(1);
    map.start();
    map.frame();
    expect(map.getPixelRatio()).toBeCloseTo(0.75, 2);
    map.end();
    map.fire("idle");
    map.frame();
    expect(map.getPixelRatio()).toBeCloseTo(0.75, 2);
    vi.runAllTimers();
    map.frame();
    expect(map.getPixelRatio()).toBe(1);
  });

  it("asks for no more frames once it is sharp", () => {
    const map = fakeMap();
    attach(map);
    map.fire("idle");
    vi.runAllTimers();
    expect(map.frame()).toBe(1);
    map.fire("idle");
    vi.runAllTimers();
    expect(map.frame()).toBe(0);
    expect(map.resizes).toBe(1);
  });

  it("stays coarse between moves that follow each other, as in navigation", () => {
    const map = fakeMap();
    attach(map);
    for (let fix = 0; fix < 5; fix++) {
      map.start();
      map.frame();
      vi.advanceTimersByTime(900);
      map.end();
      map.fire("idle");
      vi.advanceTimersByTime(100);
      map.frame();
    }
    expect(map.resizes).toBe(0);
  });

  it("stays sharp when the map jumps, as in navigation without animation", () => {
    const map = fakeMap();
    attach(map);
    vi.runAllTimers();
    map.frame();
    map.start();
    map.end();
    map.frame();
    expect(map.getPixelRatio()).toBe(1);
    expect(map.resizes).toBe(1);
  });

  it("gets sharp without an idle map, but not in the middle of the next move", () => {
    const map = fakeMap();
    attach(map);
    map.start();
    vi.runAllTimers();
    map.frame();
    expect(map.getPixelRatio()).toBeCloseTo(0.75, 2);
    map.end();
    vi.runAllTimers();
    map.frame();
    expect(map.getPixelRatio()).toBe(1);
  });

  it("follows the window's size while that changes", () => {
    const map = fakeMap();
    attach(map);
    map.size = { clientWidth: 1280, clientHeight: 720 };
    map.fire("movestart");
    map.frame();
    expect(map.getPixelRatio()).toBe(1);
  });

  it("leaves the map alone after it was stopped, also with a frame on the way", () => {
    const map = fakeMap();
    const stop = attach(map);
    map.fire("idle");
    vi.runAllTimers();
    stop();
    map.frame();
    map.fire("movestart");
    expect(map.frame()).toBe(0);
    expect(map.resizes).toBe(0);
  });
});
