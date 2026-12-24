import type { Position } from "@openwebmap/shared";
import type { Random } from "../sim/random.ts";
import { lonLat, spotOf } from "../world/roads.ts";
import type { Mode } from "./app.ts";

export interface Fix {
  at: Position;
  speed?: number;
  accuracy: number;
  bearing?: number;
}

function normal(random: Random): number {
  const u = Math.max(1e-12, random.next());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random.next());
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
/** Errors last: half a minute or so (the sky), and a few seconds (reflections). */
const SLOW_S = 40;
const FAST_S = 6;
/** Of a normal error in two directions, 68 % lie within 1.51 of its deviation: "accuracy". */
const WITHIN = 1.51;
const COARSE_CHANCE = 1 / 350;

/**
 * The GPS of one phone. Its error wanders, so it stays on one side of the road for a while and
 * drifts while the car stands. Now and then buildings make it worse for half a minute, or a
 * position comes from the network only.
 */
export class Gps {
  private readonly random: Random;
  /** Metres within which it is mostly right, under open sky. */
  private readonly usual: number;
  private readonly standsBelow: number;
  /** Some browsers send neither speed nor heading. */
  private readonly tellsMotion: boolean;
  /** … and some nothing at all while the phone stands. */
  private readonly quiet: boolean;
  private level: number;
  private worse = { forS: 0, level: 0 };
  private coarse: number;
  private readonly slow: [number, number];
  private readonly fast: [number, number];

  constructor(random: Random, mode: Mode, mayBeQuiet: boolean) {
    this.random = random;
    this.usual = random.between(3, mode === "auto" ? 9 : 12);
    this.level = this.usual * 1.5;
    this.standsBelow = mode === "pedestrian" ? 0.4 : 0.8;
    this.tellsMotion = random.chance(0.8);
    this.quiet = random.chance(0.12) && mayBeQuiet;
    // the first positions may come from the network
    this.coarse = random.chance(0.2) ? random.int(1, 3) : 0;
    this.slow = [normal(random), normal(random)];
    this.fast = [normal(random), normal(random)];
  }

  /** Out of a tunnel: it has to find itself again. */
  lost(): void {
    this.level = this.random.between(18, 30);
  }

  /** One second later, at `at` with `speed` (m/s) towards `heading`; undefined: no position came. */
  next(at: Position, speed: number, heading: number): Fix | undefined {
    const { random } = this;
    const wander = (state: [number, number], seconds: number) => {
      const keep = Math.exp(-1 / seconds);
      for (const i of [0, 1] as const)
        state[i] = state[i] * keep + normal(random) * Math.sqrt(1 - keep * keep);
    };
    wander(this.slow, SLOW_S);
    wander(this.fast, FAST_S);
    if (this.worse.forS-- <= 0 && random.chance(1 / 240))
      this.worse = { forS: random.int(15, 50), level: random.between(14, 28) };
    this.level += ((this.worse.forS > 0 ? this.worse.level : this.usual) - this.level) / 8;
    if (random.chance(COARSE_CHANCE)) this.coarse = random.int(1, 2);
    const coarse = this.coarse-- > 0;
    const drops = random.chance(0.006);
    const draws = [random.between(0.85, 1.25), normal(random), normal(random), random.next()];
    const [vague, a, b, c] = draws as [number, number, number, number];
    const stands = speed < this.standsBelow;
    if (drops || (this.quiet && speed < 0.1)) return undefined;

    const [x, y] = spotOf(at);
    if (coarse) {
      const accuracy = 60 + 90 * c;
      const [off, to] = [accuracy * Math.min(1, Math.abs(a) * 0.6), b * Math.PI];
      const there = lonLat([x + off * Math.sin(to), y + off * Math.cos(to)]);
      return { at: there, accuracy: round(accuracy, 0) };
    }
    const error = [0, 1].map(
      (i) =>
        ((this.slow[i] as number) * 0.95 + (this.fast[i] as number) * 0.3) * (this.level / WITHIN),
    ) as [number, number];
    const far = Math.max(1, Math.hypot(...error) / 35);
    const swings = Math.min(40, 3 + 8 / Math.max(speed, 0.3));
    return {
      at: lonLat([x + error[0] / far, y + error[1] / far]),
      ...(this.tellsMotion && { speed: stands ? 0 : round(Math.max(0, speed + a * 0.3), 1) }),
      accuracy: round(Math.max(3, this.level * vague), 1),
      ...(this.tellsMotion &&
        !stands && { bearing: round((heading + b * swings + 720) % 360, 0) % 360 }),
    };
  }
}
