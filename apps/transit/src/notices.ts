/** A service alert of a leg, as MOTIS gives it: texts from the operators' feeds. */
export interface Notice {
  headerText?: string;
  descriptionText?: string;
}

/** Longer descriptions are cut: the apps show a notice whole, on the leg. */
const MAX_LENGTH = 300;

const LINK = /<a\b[^>]*>.*?<\/a>|https?:\/\/[^\s<]+/gis;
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
    .replace(LINK, " ")
    .replace(TAG, " ")
    .replace(/&(?:nbsp|lt|gt|quot|apos|amp|#39);/g, (e) => ENTITY[e] ?? e)
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,)])/g, "")
    .trim();
  // "… To find out more, click on:"
  const last = text.replace(/[^.!?]*:$/, "").trim() || text;
  if (last.length <= MAX_LENGTH) return last;
  return `${last.slice(0, last.lastIndexOf(" ", MAX_LENGTH - 1)).replace(/[\s.,;:]+$/, "")} …`;
}

/**
 * Gives a notice whose headline says nothing by itself its description as the headline: SNCF's
 * "Plus d'information :" stands for "Un vol de câble empêche …". The apps show the headline. Here
 * and not in the apps, so that released Android apps have it too.
 */
export function readableNotices(legs: Iterable<{ alerts?: Notice[] }>): void {
  for (const { alerts } of legs)
    for (const a of alerts ?? []) {
      if (!a.descriptionText || !/^$|:$/.test((a.headerText ?? "").trim())) continue;
      const text = plainText(a.descriptionText);
      if (text) a.headerText = text;
    }
}
