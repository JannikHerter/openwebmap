import { distanceM } from "./geo.ts";
import type { SignAnswered, SignCheck } from "./index.ts";

/** What tells one sign from another. An answer keeps it, to find its sign in a later list. */
export type SignPlace = Pick<SignCheck, "id" | "way" | "name" | "sign" | "lngLat" | "heading">;

/** Photos place a sign some metres off, and a little differently with every new photo. */
const SAME_SPOT_M = 15;
const SAME_WAY_DEG = 45;

/** The id of a sign placed from photos: its limit, where it stands, and the way its readers drive. */
export function photoSignId({ sign, lngLat: [lng, lat], heading }: Omit<SignPlace, "id">): string {
  return `${sign}@${lat.toFixed(5)},${lng.toFixed(5)}/${heading}`;
}

const fromPhotos = (id: string) => id.includes("@");

/**
 * Whether two lists mean the same sign: the same limit, on the same road, at the same spot, for the
 * same direction. The sign across the road, or one moved down the road, is another one: what
 * somebody said about this one says nothing about it.
 */
export function sameSign(a: SignPlace, b: SignPlace): boolean {
  if (a.id !== b.id && !fromPhotos(a.id) && !fromPhotos(b.id)) return false;
  const turn = Math.abs(((a.heading - b.heading + 540) % 360) - 180);
  return (
    a.sign === b.sign &&
    (a.way === b.way || (a.name !== undefined && a.name === b.name)) &&
    turn <= SAME_WAY_DEG &&
    distanceM(a.lngLat, b.lngLat) <= SAME_SPOT_M
  );
}

/** What a person said about a sign, if anything: the last word counts. */
export function answerTo(sign: SignPlace, answers: SignAnswered[]): SignAnswered | undefined {
  return answers.findLast((a) => sameSign(a, sign));
}
