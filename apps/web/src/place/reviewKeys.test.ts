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

/** The example key of RFC 7515 (A.3). The app's ReviewsTest reads the same. */
const RFC = {
  kty: "EC",
  crv: "P-256",
  x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
  y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
  d: "jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI",
};

describe("review keys", () => {
  it("are the same on web and Android", async () => {
    expect(await parseKeys(JSON.stringify(RFC))).toEqual([RFC]);
    expect(kidOf(RFC)).toBe(
      "-----BEGIN PUBLIC KEY-----MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEf83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEXH8UTNG72bfocs3+257rn0s2ldbqkLJK2KRiMohYjlrQ==-----END PUBLIC KEY-----",
    );
  });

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
