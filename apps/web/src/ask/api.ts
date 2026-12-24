import type {
  AskAnswer,
  AskAnswerRequest,
  AskParseRequest,
  AskParseResponse,
} from "@openwebmap/shared/ask";
import { withTimeout } from "../lib/http.ts";

async function post<T>(path: string, body: object, signal: AbortSignal, ms: number): Promise<T> {
  const res = await fetch(`/api/ask/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: withTimeout(signal, ms),
  });
  if (!res.ok) throw new Error(`ask/${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** What the question asks for. Its words and an earlier query are all that goes along. */
export const parseQuestion = (request: AskParseRequest, signal: AbortSignal) =>
  // a language model takes a few seconds
  post<AskParseResponse>("parse", request, signal, 30_000);

const KEPT = 12;
/** "Open now" and "today" are true for a while only. */
const KEPT_MS = 5 * 60_000;
/** The latest answers of this tab: back from a place's card the list is there at once. */
const answers = new Map<string, { answer: AskAnswer; at: number }>();

export function keptAnswer(request: AskAnswerRequest): AskAnswer | undefined {
  const kept = answers.get(JSON.stringify(request));
  return kept && Date.now() - kept.at < KEPT_MS ? kept.answer : undefined;
}

export async function fetchAnswer(
  request: AskAnswerRequest,
  signal: AbortSignal,
): Promise<AskAnswer> {
  const answer = await post<AskAnswer>("answer", request, signal, 20_000);
  const key = JSON.stringify(request);
  answers.delete(key);
  answers.set(key, { answer, at: Date.now() });
  // the oldest first (a Map keeps insertion order)
  if (answers.size > KEPT) answers.delete(answers.keys().next().value as string);
  return answer;
}
