import { childrenOf, parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { field } from "./gtfs-rt.ts";

// Luxembourg publishes local wall clocks. Try both offsets, keeping only unambiguous times.
const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Luxembourg",
  dateStyle: "short",
  timeStyle: "short",
});
function localTime(value?: string) {
  if (!value || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value)) return;
  const utc = Date.parse(`${value.replace(" ", "T")}:00Z`);
  if (!Number.isFinite(utc)) return;
  const times = [utc - 3600000, utc - 7200000].filter((t) => clock.format(t) === value);
  if (times.length === 1) return (times[0] as number) / 1000;
}

function translations(row: XmlNode, key: string, pid: boolean) {
  const langs = pid ? ["cs"] : ["fr", "de", "en"];
  return langs.flatMap((lang) => {
    const text = textOf(row, key + (pid || lang === "fr" ? "" : lang.toUpperCase()));
    return text
      ? [field(1, [field(1, pid ? text.replaceAll("&nbsp;", " ") : text), field(2, lang)])]
      : [];
  });
}

/** Only explicit lines, no guessing stops, cancellations or times from prose. */
export function notices(
  body: Uint8Array,
  pid: boolean,
  now: number,
  route: (name: string) => string | undefined,
) {
  const root = parseXml(new TextDecoder("utf-8", { fatal: true }).decode(body)).children[0];
  const list =
    pid && root?.name === "rss"
      ? childrenOf(root, "channel")[0]
      : !pid && root?.name === "Messages"
        ? root
        : undefined;
  if (!list) throw new Error("expected transit notices");
  const parts = [field(1, [field(1, "2.0"), field(3, now)])];
  for (const row of childrenOf(list, pid ? "item" : "Message")) {
    const id = textOf(row, pid ? "guid" : "MessageID");
    const start = pid ? Number(textOf(row, "dateFrom")) : localTime(textOf(row, "DateDebut"));
    // PID explicitly leaves dateTo empty for "until further notice".
    const until = pid ? childrenOf(row, "dateTo")[0]?.text.trim() : textOf(row, "DateFin");
    const end = pid ? (until === "" ? undefined : Number(until)) : localTime(until);
    const title = translations(row, pid ? "title" : "Titre", pid);
    if (
      !id ||
      !start ||
      !Number.isSafeInteger(start) ||
      (end === undefined ? !pid : !Number.isSafeInteger(end) || start >= end || end <= now) ||
      !title.length
    )
      continue;
    const names = pid
      ? childrenOf(row, "lines").flatMap((x) =>
          childrenOf(x, "line").map((line) => line.text.trim()),
        )
      : childrenOf(row, "ElementsConcernes").flatMap((x) =>
          childrenOf(x, "ElementConcerne")
            .filter((el) => textOf(el, "ElementType") === "Ligne")
            .map((el) => textOf(el, "ElementValue") ?? ""),
        );
    const targets = new Set(names.map(route).filter((value): value is string => !!value));
    if (!targets.size) continue;
    const alert = [
      field(1, end === undefined ? field(1, start) : [field(1, start), field(2, end)]),
      ...Array.from(targets, (r) => field(5, field(2, r))),
      field(10, title),
    ];
    const description = translations(row, pid ? "description" : "Texte", pid);
    if (description.length) alert.push(field(11, description));
    parts.push(field(2, [field(1, id), field(5, alert)]));
  }
  return Buffer.concat(parts);
}
