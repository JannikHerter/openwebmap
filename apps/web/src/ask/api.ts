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
/** The latest answers of this tab: back from a place's card the list is there at once. */
const answers = new Map<string, AskAnswer>();

export const keptAnswer = (request: AskAnswerRequest): AskAnswer | undefined =>
  answers.get(JSON.stringify(request));

export async function fetchAnswer(
  request: AskAnswerRequest,
  signal: AbortSignal,
): Promise<AskAnswer> {
  const answer = await post<AskAnswer>("answer", request, signal, 20_000);
  answers.set(JSON.stringify(request), answer);
  // the oldest first (a Map keeps insertion order)
  if (answers.size > KEPT) answers.delete(answers.keys().next().value as string);
  return answer;
}
