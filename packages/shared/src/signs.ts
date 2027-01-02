import { distanceM } from "./geo.ts";
import type { SignAnswered, SignCheck } from "./index.ts";

/** What tells one sign from another. An answer keeps it, to find its sign in a later list. */
export type SignPlace = Pick<SignCheck, "id" | "way" | "name" | "sign" | "lngLat" | "heading">;

/** Photos place a sign some metres off, and a little differently with every new photo. */
const SAME_SPOT_M = 15;
const SAME_WAY_DEG = 45;

/**
 * The id of the question about a sign: its limit, and its entry in a register or, placed
 * from photos, where it stands and the way its readers drive. Then the road (`#way`): lists can disagree
 * about it, and an answer is about one road.
 */
export function signId(
  { way, sign, lngLat: [lng, lat], heading }: Omit<SignPlace, "id">,
  register?: string,
): string {
  const which = register ? `/${register}` : `@${lat.toFixed(5)},${lng.toFixed(5)}/${heading}`;
  return `${sign}${which}#${way}`;
}

const entry = (id: string) => id.replace(/#\d+$/, "");
const fromPhotos = (id: string) => id.includes("@");

/**
 * Whether two lists mean the same sign: the same limit, on the same road, at the same spot, for the
 * same direction, and in a register the same entry. The sign across the road, or one moved down the
 * road, is another one: what somebody said about this one says nothing about it.
 */
export function sameSign(a: SignPlace, b: SignPlace): boolean {
  if (entry(a.id) !== entry(b.id) && !(fromPhotos(a.id) && fromPhotos(b.id))) return false;
  const turn = Math.abs(((a.heading - b.heading + 540) % 360) - 180);
  return (
    a.sign === b.sign &&
    (a.way === b.way || (a.name !== undefined && a.name === b.name)) &&
    turn <= SAME_WAY_DEG &&
    distanceM(a.lngLat, b.lngLat) <= SAME_SPOT_M
  );
}

/**
 * Which of these signs an answer is about. Its own when it is there. Another one that could be the
 * same only when there is just one: signs placed from photos can stand side by side.
 */
export function signFinder<S extends SignPlace>(signs: readonly S[]) {
  const byId = new Map(signs.map((sign) => [sign.id, sign]));
  return (answer: SignPlace): S | undefined => {
    const own = byId.get(answer.id);
    if (own && sameSign(answer, own)) return own;
    const like = signs.filter((sign) => sameSign(answer, sign));
    return like.length === 1 ? like[0] : undefined;
  };
}

/** What one person said, by the id of the sign in this list. The last word counts, one about the very sign first. */
export function answersTo(
  signs: readonly SignPlace[],
  answers: readonly SignAnswered[],
): ReadonlyMap<string, SignAnswered> {
  const find = signFinder(signs);
  const said = new Map<string, SignAnswered>();
  for (const answer of answers) {
    const sign = find(answer);
    if (sign && (answer.id === sign.id || said.get(sign.id)?.id !== sign.id)) {
      said.set(sign.id, answer);
    }
  }
  return said;
}
