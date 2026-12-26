/**
 * One question to OpenWebMap, what our engines answered, and what was true. The format is shared
 * by everything that is judged: driving times, departures, searches, and the artificial world
 * whose truth is known by definition. Files are JSON lines, one check per line.
 */
export interface Check<Q = unknown, V = number> {
  id: string;
  kind: "drive-time" | "departure" | "route" | "search" | "closure";
  /** When the question was asked, ISO. */
  at: string;
  place: { country: string; lon: number; lat: number };
  /** Enough to ask it again. */
  question: Q;
  /** By engine, e.g. "today" and "new". Null: no answer, though another engine had one. */
  answers: Record<string, V | null>;
  truth: Truth<V>;
  verdict: Record<string, Verdict>;
  /** By engine: (answer − truth) / truth for a time, metres for a place. Missing: no answer. */
  error: Record<string, number>;
  /** Engines that were too slow twice for this question. Their answer is null. */
  timedOut?: string[];
  /** Plain facts to find causes with, e.g. road class, limit, hour. */
  features: Record<string, string | number>;
  cause?: string;
}

export interface Truth<V = number> {
  value: V;
  /** A measured number has a range: every kind of measurement is wrong in its own way. */
  low?: V;
  high?: V;
  source: string;
  method: "measured" | "register" | "second-engine" | "by-definition";
  /** None of the engines uses it as input. A check that isn't held out must not count. */
  heldOut: boolean;
}

export type Verdict = "ok" | "off" | "unclear";

/** Off by more than this, beyond the truth's own range, is a mistake … */
const OFF = 0.2;
/** … and a user notices it. */
const OFF_S = 15;

/** Is a time wrong? "unclear": wrong if the measurement were exact, but it isn't. */
export function judgeTime(answerS: number | null, truth: Truth): Verdict {
  if (answerS === null) return "off";
  const wrong = (low: number, high: number) =>
    answerS > Math.max(high * (1 + OFF), high + OFF_S) ||
    answerS < Math.min(low * (1 - OFF), low - OFF_S);
  if (wrong(truth.low ?? truth.value, truth.high ?? truth.value)) return "off";
  return wrong(truth.value, truth.value) ? "unclear" : "ok";
}

/**
 * How much of an answer is a mistake for sure, 0 to 1: for a time what lies outside the truth's
 * range (0.2: 20 % beyond it), for everything else its verdict. No answer is as bad as it gets.
 */
export function miss(c: Check, engine: string): number {
  const answer = c.answers[engine];
  if (answer === null || answer === undefined) return 1;
  if (c.kind !== "drive-time") return { ok: 0, unclear: 0.5, off: 1 }[c.verdict[engine] ?? "off"];
  const { value, low = value, high = value } = c.truth;
  return Math.min(1, Math.max(0, low - answer, answer - high) / value);
}

export function median(values: readonly number[]): number {
  return quantile(values, 0.5);
}

export function quantile(values: readonly number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? Number.NaN;
}

/** The same number for the same text in every run: a random draw that can be repeated. */
export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return (h ^ (h >>> 13)) >>> 0;
}
