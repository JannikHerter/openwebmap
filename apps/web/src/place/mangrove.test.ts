import { describe, expect, it } from "vitest";
import { validateReviewJwt } from "../../../places/src/reviews.ts";
import {
  editPayload,
  geoSubject,
  ratingToStars,
  signPayload,
  signReview,
  starsToRating,
} from "./mangrove.ts";

const keys = () =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);

describe("Mangrove reviews", () => {
  it("converts stars the way Mangrove does (one star is 0, five are 100)", () => {
    expect([1, 2, 3, 4, 5].map(starsToRating)).toEqual([0, 25, 50, 75, 100]);
    expect(ratingToStars(0)).toBe(1);
    expect(ratingToStars(100)).toBe(5);
  });

  it("puts the name in the geo subject, encoded", () => {
    expect(geoSubject(" Café Müller & Co ", [6.95, 50.94])).toBe(
      "geo:50.940000,6.950000?q=Caf%C3%A9%20M%C3%BCller%20%26%20Co&u=30",
    );
  });

  it("signs reviews the places service accepts, and nothing else", async () => {
    const now = Date.now();
    const draft = {
      name: "Kölner Dom",
      lngLat: [6.9583, 50.9413] as [number, number],
      stars: 5,
      opinion: "  Worth the climb. ",
      nickname: "Ann",
      osm: "way/4532022",
    };
    const jwt = await signReview(draft, await keys(), "https://openwebmap.example", now);
    const ok = validateReviewJwt(jwt, now);
    expect(ok).toMatchObject({ name: "Kölner Dom", lat: 50.9413, lon: 6.9583 });
    const payload = JSON.parse(
      atob((jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(payload).toMatchObject({
      rating: 100,
      opinion: "Worth the climb.",
      metadata: { client_id: "https://openwebmap.example", nickname: "Ann", osm_id: "way/4532022" },
    });

    // tampered payload: signature no longer matches
    const [h, , s] = jwt.split(".");
    const forged = btoa(JSON.stringify({ ...payload, rating: 0 }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(validateReviewJwt(`${h}.${forged}.${s}`, now)).toBe("bad signature");
    // made long ago
    expect(validateReviewJwt(jwt, now + 3600_000)).toBe("stale review");
    // outside the map
    const far = await signReview({ ...draft, lngLat: [-74, 40.7] }, await keys(), "x", now);
    expect(validateReviewJwt(far, now)).toBe("place outside the map");
    // nothing to say
    const empty = await signReview(
      { ...draft, stars: undefined, opinion: " " },
      await keys(),
      "x",
      now,
    );
    expect(validateReviewJwt(empty, now)).toBe("rating or opinion required");
  });

  it("an edit repeats what the form doesn't show, and is one the places service accepts", async () => {
    const now = 1_790_000_000_000;
    const id = "a".repeat(86);
    const original = {
      iat: now / 1000 - 3600,
      rating: 90,
      opinion: "Worth\nthe climb.",
      images: [{ src: `https://files.mangrove.reviews/${"b".repeat(43)}`, label: "Nave" }],
      metadata: {
        client_id: "https://mangrove.reviews",
        nickname: "Ann",
        osm_id: "way/4532022",
        is_personal_experience: true,
        age: 40,
      },
    };
    const same = { stars: 5, opinion: "Worth\nthe climb. ", nickname: "Ann" };
    // (Mangrove refuses an edit that changes nothing)
    expect(editPayload(id, original, same, "https://openwebmap.example", now)).toBeUndefined();

    const words = { ...same, opinion: "Worth\nthe queue." };
    const edit = editPayload(id, original, words, "https://openwebmap.example", now);
    expect(edit).toEqual({
      sub: `urn:maresi:${id}`,
      action: "edit",
      iat: now / 1000,
      // five stars on the form, but not touched: the finer rating stays
      rating: 90,
      opinion: "Worth\nthe queue.",
      images: original.images,
      metadata: { ...original.metadata, client_id: "https://openwebmap.example" },
    });
    expect(
      validateReviewJwt(await signPayload(edit as Record<string, unknown>, await keys()), now),
    ).toMatchObject({ action: "edit", id });

    // other stars, and the name taken off
    const stars = editPayload(id, original, { ...same, stars: 2, nickname: " " }, "x", now);
    expect(stars).toMatchObject({ rating: 25, opinion: "Worth\nthe climb." });
    expect(stars?.metadata).not.toHaveProperty("nickname");
    // the newest edit counts at Mangrove, also when this device's clock is behind
    expect(editPayload(id, { ...original, iat: now / 1000 + 60 }, words, "x", now)?.iat).toBe(
      now / 1000 + 61,
    );
  });

  it("says a rating at the end of a trip was a visit", async () => {
    const now = Date.now();
    const draft = { name: "Früh am Dom", lngLat: [6.9583, 50.9413] as [number, number], stars: 4 };
    const jwt = await signReview({ ...draft, visited: true }, await keys(), "x", now);
    expect(validateReviewJwt(jwt, now)).toMatchObject({ name: "Früh am Dom" });
    const payload = JSON.parse(
      atob((jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(payload.metadata.is_personal_experience).toBe(true);
    const plain = await signReview(draft, await keys(), "x", now);
    const plainPayload = JSON.parse(
      atob((plain.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(plainPayload.metadata).not.toHaveProperty("is_personal_experience");
  });
});
