import { describe, expect, it } from "vitest";
import { signReview } from "./mangrove.ts";
import { kidOf, parseKeys } from "./reviewKeys.ts";

const newKey = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const { x = "", y = "", d = "" } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { pair, jwk: { kty: "EC", crv: "P-256", x, y, d } };
};

describe("review keys", () => {
  it("are named as the reviews they sign name them", async () => {
    const { pair, jwk } = await newKey();
    const draft = { name: "Dom", lngLat: [6.9583, 50.9413] as [number, number], stars: 5 };
    const [head = ""] = (await signReview(draft, pair, "x")).split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString("utf8")).kid).toBe(kidOf(jwk));
  });

  it("come back from a file: a key, a set of keys, one from mangrove.reviews", async () => {
    const [{ jwk: a }, { jwk: b }] = [await newKey(), await newKey()];
    expect(await parseKeys(JSON.stringify(a))).toEqual([a]);
    expect(await parseKeys(JSON.stringify({ keys: [a, b] }))).toEqual([a, b]);
    const theirs = { ...a, alg: "ES256", ext: true, key_ops: ["sign"], metadata: "…" };
    expect(await parseKeys(JSON.stringify(theirs))).toEqual([a]);
  });

  it("are not taken from anything else", async () => {
    const [{ jwk: a }, { jwk: b }] = [await newKey(), await newKey()];
    const { d: _d, ...publicOnly } = a;
    // the halves of two keys: nothing it signs would be accepted
    const mixed = { ...a, d: b.d };
    for (const other of [publicOnly, mixed, { ...a, crv: "P-384" }, { ...a, x: "AA" }, null, []])
      expect(await parseKeys(JSON.stringify(other))).toEqual([]);
    expect(await parseKeys(JSON.stringify({ keys: [mixed, b] }))).toEqual([b]);
    expect(await parseKeys('{"type":"FeatureCollection","features":[]}')).toEqual([]);
    expect(await parseKeys("<gpx/>")).toEqual([]);
  });
});
