import { expect, test } from "vitest";
import { Reader, Writer } from "./wire.ts";

test("a request grows at any value", () => {
  // the first room is 1024 bytes: let each kind of value be the one that no longer fits
  for (let before = 1010; before <= 1030; before++) {
    for (const last of ["u8", "i32", "f64", "text"] as const) {
      const w = new Writer();
      const filler = Array.from({ length: before }, (_, i) => i % 251);
      for (const n of filler) w.u8(n);
      if (last === "text") w.text("Straße");
      else w[last](7);
      w.i32(-5);
      const bytes = w.bytes();
      const r = new Reader(bytes);
      // (compared once: an expect per byte takes seconds on a busy machine)
      expect(filler.map(() => r.u8())).toEqual(filler);
      if (last === "u8") expect(r.u8()).toBe(7);
      if (last === "i32") expect(r.i32()).toBe(7);
      if (last === "f64") {
        expect(new DataView(bytes.buffer).getFloat64(before, true)).toBe(7);
        r.i32();
        r.i32();
      }
      if (last === "text")
        expect(new TextDecoder().decode(new Uint8Array(r.list(() => r.u8())))).toBe("Straße");
      expect(r.i32()).toBe(-5);
    }
  }
});
