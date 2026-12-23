// Who publishes the timetables of the running import, under which licence and of which day, as a
// page: with hundreds of feeds they don't fit under every result. The apps link to it when they
// can't name everyone there (packages/shared/src/transit-credits.ts), and so do the legal notices.
import { readFileSync } from "node:fs";
import { licenseParts, licenseUrl } from "@openwebmap/shared/licenses";
import { REALTIME_PUBLISHERS, TIMETABLE_PUBLISHERS } from "@openwebmap/shared/transit-credits";

/** A feed of the import, as scripts/data/transit-feeds.py `report` writes it (feeds.json). */
export interface CreditedFeed {
  country?: string;
  credit: string;
  url?: string | null;
  licence?: string | null;
  licenceUrl?: string | null;
  /** The day of the publisher's file (YYYY-MM-DD). */
  updated?: string;
  /** Not the timetable but its delays and alerts. */
  realtime?: boolean;
}

const TEXTS = {
  en: {
    title: "Timetables",
    intro:
      "Public transport timetables in OpenWebMap come from these publishers. We join them into one timetable, leave out trips outside the next weeks, and add transfers between stops (changed data).",
    method: "How we make this timetable, and how to build the same",
    odbl: "The databases under the ODbL are available under that licence, and so are our changes to them.",
    publisher: "Publisher",
    licence: "Licence",
    updated: "File of",
    realtime: "Delays and alerts",
    europe: "Across borders",
    legal: "Legal notice",
    legalPath: "/legal-notice",
  },
  de: {
    title: "Fahrpläne",
    intro:
      "Die Fahrpläne in OpenWebMap stammen von diesen Stellen. Wir fügen sie zu einem Fahrplan zusammen, lassen Fahrten außerhalb der nächsten Wochen weg und ergänzen Umstiege zwischen Haltestellen (veränderte Daten).",
    method: "Wie wir diesen Fahrplan erstellen und wie man denselben baut",
    odbl: "Die Datenbanken unter der ODbL sind unter dieser Lizenz verfügbar, ebenso unsere Änderungen daran.",
    publisher: "Herausgeber",
    licence: "Lizenz",
    updated: "Datei vom",
    realtime: "Verspätungen und Meldungen",
    europe: "Grenzüberschreitend",
    legal: "Impressum",
    legalPath: "/impressum",
  },
  nl: {
    title: "Dienstregelingen",
    intro:
      "De dienstregelingen in OpenWebMap komen van deze uitgevers. We voegen ze samen tot één dienstregeling, laten ritten buiten de komende weken weg en voegen overstappen tussen haltes toe (gewijzigde gegevens).",
    method: "Hoe we deze dienstregeling maken en hoe je dezelfde bouwt",
    odbl: "De databases onder de ODbL zijn onder die licentie beschikbaar, net als onze wijzigingen erin.",
    publisher: "Uitgever",
    licence: "Licentie",
    updated: "Bestand van",
    realtime: "Vertragingen en meldingen",
    europe: "Grensoverschrijdend",
    legal: "Juridische kennisgeving",
    legalPath: "/nl/legal-notice",
  },
  fr: {
    title: "Horaires",
    intro:
      "Les horaires des transports publics dans OpenWebMap viennent de ces producteurs. Nous les réunissons en un seul horaire, retirons les courses hors des prochaines semaines et ajoutons des correspondances entre arrêts (données modifiées).",
    method: "Comment nous construisons cet horaire, et comment refaire le même",
    odbl: "Les bases de données sous ODbL sont disponibles sous cette licence, tout comme nos modifications.",
    publisher: "Producteur",
    licence: "Licence",
    updated: "Fichier du",
    realtime: "Retards et alertes",
    europe: "Transfrontalier",
    legal: "Mentions légales",
    legalPath: "/fr/legal-notice",
  },
  tr: {
    title: "Tarifeler",
    intro:
      "OpenWebMap'teki toplu taşıma tarifeleri bu yayıncılardan gelir. Onları tek bir tarifede birleştirir, önümüzdeki haftaların dışındaki seferleri çıkarır ve duraklar arası aktarmaları ekleriz (değiştirilmiş veriler).",
    method: "Bu tarifeyi nasıl oluşturuyoruz ve aynısı nasıl oluşturulur",
    odbl: "ODbL kapsamındaki veritabanları ve bunlarda yaptığımız değişiklikler bu lisansla kullanılabilir.",
    publisher: "Yayıncı",
    licence: "Lisans",
    updated: "Dosya tarihi",
    realtime: "Gecikmeler ve uyarılar",
    europe: "Sınır ötesi",
    legal: "Yasal bilgiler",
    legalPath: "/tr/legal-notice",
  },
  ar: {
    title: "جداول المواعيد",
    intro:
      "تأتي جداول مواعيد النقل العام في OpenWebMap من هذه الجهات الناشرة. نجمعها في جدول واحد، ونحذف الرحلات الواقعة خارج الأسابيع القادمة، ونضيف التنقلات بين المحطات (بيانات معدّلة).",
    method: "كيف نُعدّ هذا الجدول وكيف يمكن إنشاء الجدول نفسه",
    odbl: "قواعد البيانات الخاضعة لترخيص ODbL متاحة بموجب هذا الترخيص، وكذلك تعديلاتنا عليها.",
    publisher: "الجهة الناشرة",
    licence: "الترخيص",
    updated: "تاريخ الملف",
    realtime: "التأخيرات والتنبيهات",
    europe: "عبر الحدود",
    legal: "إشعار قانوني",
    legalPath: "/ar/legal-notice",
  },
} as const;

/** How the merged timetable is made: the ODbL asks for "the method of making the alterations" (4.6 b). */
const METHOD =
  "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/transit-timetable.md";

/** The feeds of the running import; those of the build when it doesn't say (an older import). */
export function loadCredits(path: string): CreditedFeed[] {
  try {
    const feeds = JSON.parse(readFileSync(path, "utf8")) as CreditedFeed[];
    if (feeds.length) return feeds;
  } catch {
    // (none yet)
  }
  const row = ({ name, licence, url }: (typeof TIMETABLE_PUBLISHERS)[number]) => ({
    credit: name,
    licence,
    licenceUrl: licenseUrl(licence),
    url,
  });
  return [
    ...TIMETABLE_PUBLISHERS.map(row),
    ...REALTIME_PUBLISHERS.map((p) => ({ ...row(p), realtime: true })),
  ];
}

const html = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A link when the address is a web address (the texts and addresses come from the feed list). */
const link = (text: string, url?: string | null) =>
  url && /^https?:\/\//.test(url)
    ? `<a href="${html(url)}" rel="noopener noreferrer">${html(text)}</a>`
    : html(text);

/** A text of ours, its licence names linked. */
const licensed = (text: string) =>
  licenseParts(text)
    .map((p) => (typeof p === "string" ? html(p) : link(p.text, p.url)))
    .join("");

/** The page in the first of our languages in `wanted` ("de-CH", an Accept-Language header …). */
export function creditsPage(feeds: CreditedFeed[], wanted: string): string {
  const lang = wanted
    .toLowerCase()
    .split(",")
    .map((l) => l.trim().split(/[-;]/)[0] ?? "")
    .find((l): l is keyof typeof TEXTS => Object.hasOwn(TEXTS, l));
  const locale = lang ?? "en";
  const t = TEXTS[locale];
  const region = new Intl.DisplayNames([locale], { type: "region" });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const groups = new Map<string, CreditedFeed[]>();
  for (const f of feeds) {
    const code = f.country?.toUpperCase() ?? "";
    const name =
      code === "EU" ? t.europe : /^[A-Z]{2}$/.test(code) ? (region.of(code) ?? code) : "";
    groups.set(name, [...(groups.get(name) ?? []), f]);
  }
  const odbl = feeds.some((f) => f.licence?.startsWith("ODbL"));
  const compare = new Intl.Collator(locale).compare;
  const sections = [...groups]
    .sort(([a], [b]) => compare(a, b))
    .map(([country, list]) => {
      // (a publisher with several feeds of the same licence and day: once)
      const rows = new Set(
        list
          .sort((a, b) => compare(a.credit, b.credit))
          .map((f) => {
            const when = f.updated && !Number.isNaN(Date.parse(f.updated));
            return (
              `<tr><td><bdi>${link(f.credit, f.url)}</bdi>${f.realtime ? ` (${t.realtime})` : ""}</td><td>${link(f.licence ?? "", f.licenceUrl)}</td>` +
              `<td>${when ? `<time datetime="${html(f.updated ?? "")}">${day.format(new Date(f.updated ?? ""))}</time>` : ""}</td></tr>`
            );
          }),
      );
      return `${country ? `<h2>${html(country)}</h2>\n` : ""}<table><thead><tr><th>${t.publisher}</th><th>${t.licence}</th><th>${t.updated}</th></tr></thead><tbody>\n${[...rows].join("\n")}\n</tbody></table>`;
    });
  return `<!doctype html>
<html lang="${locale}"${locale === "ar" ? ' dir="rtl"' : ""}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta name="robots" content="noindex" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/legal.css" />
<style>table { width: 100%; border-collapse: collapse } th, td { padding: 0.3rem 0; padding-inline-end: 1rem; text-align: start; vertical-align: top } td:first-child { overflow-wrap: anywhere } th:first-child { width: 55% } th:last-child, td:last-child { white-space: nowrap; padding-inline-end: 0 }</style>
<title>${t.title} · OpenWebMap</title>
</head>
<body>
<header><a class="home" href="/"><img src="/icon.svg" alt="" width="28" height="28" />OpenWebMap</a>
<nav><a href="${t.legalPath}">${t.legal}</a></nav></header>
<main>
<h1>${t.title}</h1>
<p>${t.intro} ${link(t.method, METHOD)}.${odbl ? ` ${licensed(t.odbl)}` : ""}</p>
${sections.join("\n")}
</main>
</body>
</html>
`;
}
