import type {
  SignAnswer,
  SignAnswered,
  SignAnswers,
  SignCheck,
  SignChecks,
  StreetPicture,
} from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { sameSign } from "@openwebmap/shared/signs";
import type { FeatureCollection, MultiLineString, Point } from "geojson";
import { useState } from "react";
import { bearingDeg, distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { useStored } from "../lib/storage.ts";
import { SIGNS_URL } from "./available.ts";

const NOBODY: SignAnswers = { person: "", answers: [] };
/** Answers this device had no room for: they last as long as the page. */
let unstored: SignAnswers | undefined;

/** What this person said about signs. It stays on the device. */
export function useAnswers() {
  const [stored, store] = useStored<SignAnswers>("sign-opinions", NOBODY);
  const [kept, keep] = useState(unstored);
  const mine = kept ?? stored;
  return {
    mine,
    /** They are not stored: only a file keeps them. */
    lost: kept !== undefined,
    /** Replaces what was said about `sign`; undefined takes it back. */
    answer(sign: SignCheck, said: SignAnswered | undefined) {
      const others = mine.answers.filter((a) => !sameSign(a, sign));
      const next = {
        person: mine.person || Math.random().toString(36).slice(2) + Date.now().toString(36),
        answers: said ? [...others, said] : others,
      };
      unstored = store(next) ? undefined : next;
      keep(unstored);
    },
  };
}

export async function loadSignChecks(signal?: AbortSignal): Promise<SignChecks | undefined> {
  const res = await fetch(SIGNS_URL, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`speed signs: HTTP ${res.status}`);
  return res.status === 204 ? undefined : ((await res.json()) as SignChecks);
}

/** Answers by the id a sign has in this list. */
export type Said = ReadonlyMap<string, SignAnswered>;

export function saidAbout(signs: SignCheck[], answers: SignAnswered[]): Said {
  const said = new Map<string, SignAnswered>();
  for (const answer of answers) {
    for (const sign of signs) if (sameSign(answer, sign)) said.set(sign.id, answer);
  }
  return said;
}

/**
 * open: a question. said: this person called it right, which is one opinion. confirmed: two
 * people did. gone: this person called it wrong or couldn't tell.
 */
export type SignState = "open" | "said" | "confirmed" | "gone";

export function signState(sign: SignCheck, answer: SignAnswer | undefined): SignState {
  if (answer && answer !== "right") return "gone";
  if (sign.confirmed) return "confirmed";
  return answer ? "said" : "open";
}

export function nearestOpen(
  signs: SignCheck[],
  said: Said,
  from: LngLat,
  skipped: ReadonlySet<string> = new Set(),
): SignCheck | undefined {
  let best: SignCheck | undefined;
  let bestM = Number.POSITIVE_INFINITY;
  for (const sign of signs) {
    if (signState(sign, said.get(sign.id)?.answer) !== "open" || skipped.has(sign.id)) continue;
    const m = distanceM(sign.lngLat, from);
    if (m >= bestM) continue;
    best = sign;
    bestM = m;
  }
  return best;
}

export function signFeatures(
  signs: SignCheck[],
  said: Said,
  current?: SignCheck,
): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: signs.flatMap((sign) => {
      const state = signState(sign, said.get(sign.id)?.answer);
      if (state === "gone" && sign !== current) return [];
      return {
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: sign.lngLat },
        properties: { id: sign.id, state, current: sign === current, limit: String(sign.sign) },
      };
    }),
  };
}

const HEAD_M = 7;
const RAD = Math.PI / 180;

/** The road a question is about, as an arrow the way the sign's readers drive. */
export function roadArrow({
  road,
  lngLat,
  heading,
}: SignCheck): FeatureCollection<MultiLineString> {
  const line = decodePolyline(road, 5);
  const tip = line.at(-1) ?? lngLat;
  const before = line.findLast((p) => distanceM(p, tip) > 1);
  const back = (before ? bearingDeg(before, tip) : heading) + 180;
  const side = (turn: number): LngLat => {
    const degrees = HEAD_M / EARTH_RADIUS_M / RAD;
    const angle = (back + turn) * RAD;
    return [
      tip[0] + (degrees * Math.sin(angle)) / Math.cos(tip[1] * RAD),
      tip[1] + degrees * Math.cos(angle),
    ];
  };
  const coordinates = [line, [side(-35), tip, side(35)]];
  const geometry = { type: "MultiLineString" as const, coordinates };
  return { type: "FeatureCollection", features: [{ type: "Feature", geometry, properties: {} }] };
}

export interface CropPart {
  src: string;
  /** In parts of the crop's width: where this image goes, and how large it is. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The crop's width, in heights of the sign; and what of it is above the sign. */
const SIDE = 2.6;
const ABOVE = 0.2;

/**
 * The sign cut out of its photo, with the post below it (a panel there changes what the sign
 * means): the images that cover the square, and where. A 360° picture comes in its sharp tiles,
 * only those the square touches, a flat one whole.
 */
export function signCrop(
  {
    box: [left, top, right, bottom],
    size: [width, height],
  }: Pick<NonNullable<SignCheck["photo"]>, "box" | "size">,
  picture: Pick<StreetPicture, "url" | "tiles" | "collection" | "id">,
): CropPart[] {
  const sign = Math.max(bottom - top, right - left);
  const side = SIDE * sign;
  let x = (left + right) / 2 - side / 2;
  const y = Math.max(0, Math.min(top - ABOVE * sign, height - side));
  // a sign at the edge of a flat photo; a 360° one goes on at its other edge
  if (!picture.tiles) x = Math.max(0, Math.min(x, width - side));
  const { cols, rows } = picture.tiles ?? { cols: 1, rows: 1 };
  const w = width / cols;
  const h = height / rows;
  const parts: CropPart[] = [];
  for (let row = Math.max(0, Math.floor(y / h)); row < rows && row * h < y + side; row++) {
    for (let col = Math.floor(x / w); col * w < x + side; col++) {
      if (!picture.tiles && col !== 0) continue;
      const src = picture.tiles
        ? `/api/places/v1/street/${picture.collection}/${picture.id}/tiles/${((col % cols) + cols) % cols}/${row}`
        : picture.url;
      parts.push({
        src,
        left: (col * w - x) / side,
        top: (row * h - y) / side,
        width: w / side,
        height: h / side,
      });
    }
  }
  return parts;
}
