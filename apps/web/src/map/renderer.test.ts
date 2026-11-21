import { describe, expect, it } from "vitest";
import { isSoftwareRenderer, litePixelRatio } from "./renderer.ts";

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
