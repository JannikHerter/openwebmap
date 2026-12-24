/** A service alert of a leg, as MOTIS gives it: texts from the operators' feeds. */
export interface Notice {
  headerText?: string;
  descriptionText?: string;
}

/** Longer descriptions are cut: the apps show a notice whole, on the leg. */
const MAX_LENGTH = 300;
/** Of the publisher's HTML no more is read: the patterns take long on very long texts. */
const MAX_HTML = 4000;

const LINK = /<a\b([^>]*)>[^<]*(?:<(?!\/a>)[^<]*)*<\/a>/gi;
const URL_TEXT = /(?:https?:\/\/|\bwww\.)[^\s<]*[^\s<.,;:!?)]/gi;
/** Only what is a tag for sure: "<Sperrung>" isn't. */
const TAG = /<\/?(?:p|br|span|div|b|strong|i|em|u|a|ul|ol|li|h\d|font)\b[^>]*>/gi;
const ENTITY: Record<string, string> = {
  "&nbsp;": " ",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&amp;": "&",
};

/** An operator's HTML as one line of text, without its links and the words that only lead to one. */
function plainText(html: string): string {
  const text = html
    .slice(0, MAX_HTML)
    .replace(html.length > MAX_HTML ? /<[^>]*$/ : "", "") // a tag cut in two
    .replace(LINK, (link, attributes: string) => (/\bhref\b/i.test(attributes) ? " " : link))
    .replace(URL_TEXT, " ")
    .replace(TAG, " ")
    .replace(/&(?:nbsp|lt|gt|quot|apos|amp|#39);/g, (e) => ENTITY[e] ?? e)
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,)])/g, "")
    .trim();
  // "… To find out more, click on:"
  const last = text.replace(/[^.!?]*:$/, "").trim() || text;
  if (last.length <= MAX_LENGTH) return last;
  const space = last.lastIndexOf(" ", MAX_LENGTH - 1);
  return `${last.slice(0, space > 0 ? space : MAX_LENGTH).replace(/[\s.,;:]+$/, "")} …`;
}

/**
 * Adds the description to a headline that ends in a colon, and puts it where there is none: SNCF's
 * "Plus d'information :" says nothing without "Un vol de câble empêche …". The apps show only the
 * headline. Here and not in the apps, so that released Android apps have it too.
 */
export function readableNotices(legs: Iterable<{ alerts?: Notice[] }>): void {
  for (const { alerts } of legs)
    for (const a of alerts ?? []) {
      const head = (a.headerText ?? "").trim();
      if (!a.descriptionText || (head && !head.endsWith(":"))) continue;
      const text = plainText(a.descriptionText);
      if (text) a.headerText = head ? `${head} ${text}` : text;
    }
}
