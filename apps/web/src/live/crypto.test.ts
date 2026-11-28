import { describe, expect, it } from "vitest";
import { decryptPosition, encryptPosition, importKey, newKey } from "./crypto.ts";

describe("live location encryption", () => {
  const position = { lat: 50.9413, lon: 6.9583, accuracy: 12, t: 1_795_000_000_000 };

  it("round-trips through the text form of the key, as in the link", async () => {
    const { key, text } = await newKey();
    const blob = await encryptPosition(key, position);
    expect(blob.iv).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const viewer = await importKey(text);
    if (!viewer) throw new Error("key import failed");
    expect(await decryptPosition(viewer, blob)).toEqual(position);
  });

  it("the relay sees nothing readable", async () => {
    const { key } = await newKey();
    const blob = await encryptPosition(key, position);
    expect(blob.data).not.toContain("50.94");
    expect(
      atob(
        blob.data
          .replace(/-/g, "+")
          .replace(/_/g, "/")
          .padEnd(Math.ceil(blob.data.length / 4) * 4, "="),
      ),
    ).not.toContain("lat");
  });

  it("fails closed with the wrong key or tampered data", async () => {
    const a = await newKey();
    const b = await newKey();
    const blob = await encryptPosition(a.key, position);
    const other = await importKey(b.text);
    if (!other) throw new Error("key import failed");
    expect(await decryptPosition(other, blob)).toBeUndefined();
    const own = await importKey(a.text);
    if (!own) throw new Error("key import failed");
    // one character in the middle becomes another one (the last ones can decode to the same
    // bytes: this test failed about once in a thousand runs when it changed those)
    const mid = Math.floor(blob.data.length / 2);
    const other6 = blob.data[mid] === "A" ? "B" : "A";
    const tampered = {
      ...blob,
      data: `${blob.data.slice(0, mid)}${other6}${blob.data.slice(mid + 1)}`,
    };
    expect(await decryptPosition(own, tampered)).toBeUndefined();
  });

  it("rejects keys of the wrong size", async () => {
    expect(await importKey("abc")).toBeUndefined();
  });
});
