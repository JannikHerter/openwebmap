import { ASK_QUESTION_MAX } from "@openwebmap/shared/ask";
import { sameName } from "../place/saved.ts";
import { type ParsedQuery, parseQuery } from "../search/intent.ts";
import type { Place } from "../search/photon.ts";

/** How a question starts, in the languages of the service's rules and of the app. */
const QUESTION =
  /^(where|which|what|who|is|are|does|can|wo|wohin|welche[rs]?|was|wer|gibt|kann|waar|welke?|wat|wie|kan|où|ou|quel(le)?s?|que|qui|est-ce|y|nerede|neresi|hangi|ne|var|أين|اين|ما|هل|أي)\s+\S+\s+\S/iu;

export const isQuestion = (text: string) => /[?؟]\s*$/.test(text) || QUESTION.test(text);

/**
 * The words are the name or the address of a place that was found: "Kölner Dom", "Hauptstraße 12
 * Ulm" (the rest of the words are in its address), or that name as far as it is typed.
 */
function names(text: string, place: Place): boolean {
  if (sameName(place.name, text)) return true;
  const typed = text.toLocaleLowerCase();
  const name = place.name.toLocaleLowerCase();
  if (name.startsWith(typed)) return true;
  if (!typed.startsWith(name)) return false;
  const address = (place.address ?? "").toLocaleLowerCase();
  return typed
    .slice(name.length)
    .split(/[\s,]+/)
    .every((word) => address.includes(word));
}

/**
 * Whether the search box offers "Ask the map" for these words: a question, or several words of
 * which the search box's own rules (intent.ts) don't understand all, unless they name one of the
 * places found. One word is a name or a category: the search is there for that.
 */
export function offersAsk(
  text: string,
  found: Place[],
  parsed: ParsedQuery = parseQuery(text),
): boolean {
  const words = text.trim();
  if (words.length > ASK_QUESTION_MAX) return false;
  if (isQuestion(words)) return true;
  // (prices and ratings are understood there too, but only to say that nobody knows them)
  if (parsed.intent && !parsed.intent.notes.length) return false;
  return /\p{L}{2}[^\s]*[\s,]+\S/u.test(words) && !found.some((p) => names(words, p));
}
