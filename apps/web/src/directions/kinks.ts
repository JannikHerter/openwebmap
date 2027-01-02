import type { ValhallaManeuver } from "./valhalla.ts";

/** Longer than this the road really goes two ways, and a driver needs both turns. */
const KINK_MAX_KM = 0.01;
/** A way straight across a main road turns less than this over both turns together. */
const KINK_MIN_TURN_DEG = 20;

/** -1 for a turn to the left, 1 to the right (Valhalla's slight, normal and sharp turns). */
function side(type: number): number {
  if (type >= 9 && type <= 11) return 1;
  return type >= 14 && type <= 16 ? -1 : 0;
}

/**
 * Side roads are often drawn with a short bend to meet the main road at a right angle. Where
 * another road begins at that bend, Valhalla makes a turn of it: "Turn left to stay on L 275",
 * 6 m before the turn right that is all a driver sees. Such a bend is left out and counts as
 * the end of the road before it. A short piece of another road stays, since there the driver
 * goes left onto the main road and right off it again.
 * Android: core/api/Kinks.kt.
 */
export function withoutKinks(maneuvers: ValhallaManeuver[]): ValhallaManeuver[] {
  const kept: ValhallaManeuver[] = [];
  for (const [i, m] of maneuvers.entries()) {
    const before = kept.at(-1);
    const joined = before && joinKink(before, m, maneuvers[i + 1]);
    if (joined) kept[kept.length - 1] = joined;
    else kept.push(m);
  }
  return kept;
}

/** The maneuver before with the bend `m` at its end, or undefined if `m` is a turn of its own. */
function joinKink(
  before: ValhallaManeuver,
  m: ValhallaManeuver,
  next?: ValhallaManeuver,
): ValhallaManeuver | undefined {
  const to = next ? side(next.type) : 0;
  if (!next || !to || side(m.type) !== -to || m.length > KINK_MAX_KM) return undefined;
  const names = m.street_names ?? [];
  const road = before.street_names ?? [];
  if (names.length ? !names.every((n) => road.includes(n)) : road.length) return undefined;
  if (m.bearing_before === undefined || next.bearing_after === undefined) return undefined;
  const turn = ((next.bearing_after - m.bearing_before + 540) % 360) - 180;
  if (turn * to < KINK_MIN_TURN_DEG) return undefined;

  const joined = {
    ...before,
    length: before.length + m.length,
    time: before.time + m.time,
    end_shape_index: m.end_shape_index,
  };
  // "Turn right. Then turn left to stay on …": name the real turn instead
  if (before.verbal_multi_cue) {
    const said = before.verbal_pre_transition_instruction;
    const bend = m.verbal_transition_alert_instruction;
    const real = next.verbal_transition_alert_instruction;
    if (!said || !bend || !real || !said.endsWith(bend)) return undefined;
    joined.verbal_pre_transition_instruction = said.slice(0, -bend.length) + real;
  }
  return joined;
}
