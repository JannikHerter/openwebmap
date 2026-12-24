import { spotOf } from "../world/roads.ts";
import type { Mode } from "./app.ts";
import { type Path, turnOf } from "./path.ts";

/** Where on the path somebody is at the end of a second, and how fast (m/s). */
export interface Moment {
  atM: number;
  speed: number;
}

const CELL_M = 2;
const STEPS_PER_S = 5;

/**
 * Drives a path second by second: as fast as the roads allow (times `pace`), slower round corners
 * and through jams, braking in time, standing at every halt.
 */
export function move(path: Path, mode: Mode, pace: number): Moment[] {
  const own = { auto: Infinity, bicycle: 17, pedestrian: 4.8 }[mode];
  const [speedsUp, brakes] = mode === "auto" ? [1.6, 1.9] : [0.8, 1.5];
  const cells = Math.ceil(path.lengthM / CELL_M) + 2;
  const limit = new Float64Array(cells).fill(Infinity);
  const cap = (fromM: number, toM: number, speed: number) => {
    for (let i = Math.floor(fromM / CELL_M); i <= Math.ceil(toM / CELL_M) && i < cells; i++)
      if (i >= 0) limit[i] = Math.min(limit[i] as number, speed);
  };
  let begin = 0;
  path.pieces.forEach((piece, i) => {
    cap(begin, begin + piece.lengthM, (Math.min(piece.kph, own) * pace) / 3.6);
    const next = path.pieces[i + 1];
    begin += piece.lengthM;
    if (!next || mode === "pedestrian") return;
    const turn = turnOf(spotOf(piece.a), spotOf(piece.b), spotOf(next.b));
    if (turn > 20) cap(begin - 3, begin + 3, Math.max(1.5, 14 * Math.exp((20 - turn) / 60)));
  });
  for (const { fromM, toM, kph } of path.slow) cap(fromM, toM, kph / 3.6);
  for (let i = cells - 2; i >= 0; i--)
    limit[i] = Math.min(
      limit[i] as number,
      Math.sqrt((limit[i + 1] as number) ** 2 + 2 * brakes * CELL_M),
    );

  const halts = [...path.halts].sort((a, b) => a.atM - b.atM);
  const moments: Moment[] = [{ atM: 0, speed: 0 }];
  let [atM, speed, stands] = [0, 0, 0];
  while (atM < path.lengthM || stands > 0 || halts.length) {
    for (let step = 0; step < STEPS_PER_S; step++) {
      if (stands > 0) {
        stands -= 1 / STEPS_PER_S;
        continue;
      }
      const stopM = halts[0]?.atM ?? path.lengthM;
      const allowed = Math.min(
        limit[Math.floor(atM / CELL_M)] as number,
        Math.sqrt(2 * brakes * Math.max(0, stopM - atM)),
      );
      speed = Math.min(speed + speedsUp / STEPS_PER_S, allowed);
      atM += speed / STEPS_PER_S;
      if (stopM - atM > 0.3) continue;
      [atM, speed] = [stopM, 0];
      stands = halts.shift()?.seconds ?? 0;
      if (!stands && atM >= path.lengthM) break;
    }
    moments.push({ atM, speed });
  }
  return moments;
}
