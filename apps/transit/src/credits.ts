// Who publishes the timetables of the running import, under which licence and of which day, as a
// page: with hundreds of feeds they don't fit under every result. The apps link to it when they
// can't name everyone there (packages/shared/src/transit-credits.ts), and so do the legal notices.
import { readFileSync } from "node:fs";
import { licenseParts, licenseUrl } from "@openwebmap/shared/licenses";
import { POSITIONS, REALTIME, TIMETABLES } from "./publishers.ts";
import type { SharingPublisher } from "./sharing-credits.ts";

/** A feed of the import, as scripts/data/transit-feeds.py `report` writes it (feeds.json). */
export interface CreditedFeed {
  id?: string;
  country?: string;
  credit: string;
  url?: string | null;
  licence?: string | null;
  licenceUrl?: string | null;
  /** The day of the publisher's file (YYYY-MM-DD). */
  updated?: string;
  /** Not the timetable but its delays and alerts. */
  realtime?: boolean;
  /** Not the timetable but where its stops are. */
  positions?: boolean;
}

const TEXTS = {
  // (`ours`: no full stop right after the licence, licenseParts would take it for a longer version)
  en: {
    title: "Timetables",
    intro:
      "Public transport timetables in OpenWebMap come from these publishers. We join them into one timetable, leave out trips outside the next weeks, and add transfers between stops (changed data).",
    live: "We filter live updates and match them to the timetable. Adapted live data retains its listed licence.",
    method: "How we make this timetable, and how to build the same",
    odbl: "The databases under the ODbL are available under that licence, and so are our changes to them.",
    ours: "Our own rights in this merged timetable are licensed under CC BY-SA 4.0, the publishers' data in it stays under the licence listed with each of them.",
    polregio: "POLREGIO S.A. provides GTFS data and accepts no liability for its use.",
    hzpp: "We check for updates daily. OpenWebMap is independent of HŽ Passenger Transport Ltd. Contact OpenWebMap with questions or complaints about the app or its content. For official travel information and transport complaints, contact HŽ Passenger Transport Ltd.",
    bods: "The timetables of Great Britain are taken from the UK Department for Transport's Bus Open Data Service. While the Secretary of State strives to preserve the integrity and quality of the information there, the Secretary of State cannot warrant its accuracy or quality. OpenWebMap isn't endorsed by or affiliated with the Department.",
    sharing: "Shared bikes, scooters and cars",
    sharingIntro:
      "Where the vehicles are comes from these publishers. We select vehicles and return points for trips and match parking zones to public bike stands in Dublin.",
    publisher: "Publisher",
    licence: "Licence",
    updated: "File of",
    realtime: "Delays and alerts",
    positions: "station positions, some corrected by us",
    europe: "Across borders",
    legal: "Legal notice",
    legalPath: "/legal-notice",
  },
  de: {
    title: "Fahrpläne",
    intro:
      "Die Fahrpläne in OpenWebMap stammen von diesen Stellen. Wir fügen sie zu einem Fahrplan zusammen, lassen Fahrten außerhalb der nächsten Wochen weg und ergänzen Umstiege zwischen Haltestellen (veränderte Daten).",
    live: "Wir filtern Echtzeitdaten und ordnen sie dem Fahrplan zu. Auch die bearbeiteten Echtzeitdaten stehen unter der jeweils angegebenen Lizenz.",
    method: "Wie wir diesen Fahrplan erstellen und wie man denselben baut",
    odbl: "Die Datenbanken unter der ODbL sind unter dieser Lizenz verfügbar, ebenso unsere Änderungen daran.",
    ours: "Unsere eigenen Rechte an diesem zusammengeführten Fahrplan stehen unter CC BY-SA 4.0, die Daten der Herausgeber darin bleiben unter der jeweils genannten Lizenz.",
    polregio: "POLREGIO S.A. stellt GTFS-Daten bereit und haftet nicht für deren Nutzung.",
    hzpp: "Wir prüfen täglich auf Änderungen. OpenWebMap ist unabhängig von HŽ Passenger Transport Ltd. Bei Fragen oder Beschwerden zur App oder ihren Inhalten wenden Sie sich an OpenWebMap, für offizielle Reiseauskünfte und Beschwerden zur Beförderung an HŽ Passenger Transport Ltd.",
    bods: "Die Fahrpläne Großbritanniens stammen aus dem Bus Open Data Service des britischen Verkehrsministeriums. Der Verkehrsminister bemüht sich, die Integrität und Qualität der Informationen dort zu erhalten, kann aber für ihre Richtigkeit oder Qualität keine Gewähr übernehmen. OpenWebMap wird vom Ministerium nicht unterstützt und ist nicht mit ihm verbunden.",
    sharing: "Geteilte Räder, Roller und Autos",
    sharingIntro:
      "Wo die Fahrzeuge stehen, wissen wir von diesen Stellen. Wir wählen Fahrzeuge und Rückgabeorte für Fahrten aus und gleichen in Dublin die Parkzonen mit öffentlichen Radständern ab.",
    publisher: "Herausgeber",
    licence: "Lizenz",
    updated: "Datei vom",
    realtime: "Verspätungen und Meldungen",
    positions: "Lage der Bahnhöfe, teils von uns korrigiert",
    europe: "Grenzüberschreitend",
    legal: "Impressum",
    legalPath: "/impressum",
  },
  nl: {
    title: "Dienstregelingen",
    intro:
      "De dienstregelingen in OpenWebMap komen van deze uitgevers. We voegen ze samen tot één dienstregeling, laten ritten buiten de komende weken weg en voegen overstappen tussen haltes toe (gewijzigde gegevens).",
    live: "We filteren actuele gegevens en koppelen ze aan de dienstregeling. De vermelde licentie geldt ook voor de aangepaste actuele gegevens.",
    method: "Hoe we deze dienstregeling maken en hoe je dezelfde bouwt",
    odbl: "De databases onder de ODbL zijn onder die licentie beschikbaar, net als onze wijzigingen erin.",
    ours: "Onze eigen rechten op deze samengevoegde dienstregeling vallen onder CC BY-SA 4.0, de gegevens van de uitgevers daarin blijven onder de licentie die bij elk van hen staat.",
    polregio:
      "POLREGIO S.A. levert GTFS-gegevens en aanvaardt geen aansprakelijkheid voor het gebruik ervan.",
    hzpp: "We controleren dagelijks op wijzigingen. OpenWebMap is onafhankelijk van HŽ Passenger Transport Ltd. Neem bij vragen of klachten over de app of de inhoud contact op met OpenWebMap. Neem voor officiële reisinformatie en klachten over het vervoer contact op met HŽ Passenger Transport Ltd.",
    bods: "De dienstregelingen van Groot-Brittannië komen uit de Bus Open Data Service van het Britse ministerie van Verkeer. De minister streeft ernaar de integriteit en kwaliteit van de informatie daar te bewaren, maar kan niet instaan voor de juistheid of kwaliteit ervan. OpenWebMap wordt niet door het ministerie ondersteund en is er niet aan verbonden.",
    sharing: "Deelfietsen, -scooters en -auto's",
    sharingIntro:
      "Waar de voertuigen staan, weten we van deze uitgevers. We selecteren voertuigen en inleverpunten voor ritten en koppelen in Dublin parkeerzones aan openbare fietsenrekken.",
    publisher: "Uitgever",
    licence: "Licentie",
    updated: "Bestand van",
    realtime: "Vertragingen en meldingen",
    positions: "ligging van de stations, deels door ons gecorrigeerd",
    europe: "Grensoverschrijdend",
    legal: "Juridische kennisgeving",
    legalPath: "/nl/legal-notice",
  },
  fr: {
    title: "Horaires",
    intro:
      "Les horaires des transports publics dans OpenWebMap viennent de ces producteurs. Nous les réunissons en un seul horaire, retirons les courses hors des prochaines semaines et ajoutons des correspondances entre arrêts (données modifiées).",
    live: "Nous filtrons les données en temps réel et les associons aux horaires. Les données en temps réel adaptées restent sous la licence indiquée.",
    method: "Comment nous construisons cet horaire, et comment refaire le même",
    odbl: "Les bases de données sous ODbL sont disponibles sous cette licence, tout comme nos modifications.",
    ours: "Nos propres droits sur cet horaire réuni sont placés sous CC BY-SA 4.0, les données des producteurs qu'il contient restent sous la licence indiquée pour chacun.",
    polregio:
      "POLREGIO S.A. fournit des données GTFS et décline toute responsabilité quant à leur utilisation.",
    hzpp: "Nous vérifions les mises à jour chaque jour. OpenWebMap est indépendant de HŽ Passenger Transport Ltd. Pour toute question ou réclamation concernant l’application ou son contenu, contactez OpenWebMap. Pour les informations officielles sur les voyages et les réclamations concernant le transport, contactez HŽ Passenger Transport Ltd.",
    bods: "Les horaires de Grande-Bretagne proviennent du Bus Open Data Service du ministère britannique des Transports. Le ministre s'efforce de préserver l'intégrité et la qualité des informations de ce service, mais ne peut en garantir l'exactitude ni la qualité. OpenWebMap n'est ni approuvé par le ministère ni affilié à celui-ci.",
    sharing: "Vélos, trottinettes et voitures en libre-service",
    sharingIntro:
      "La position des véhicules vient de ces producteurs. Nous sélectionnons les véhicules et les points de retour pour les trajets. À Dublin, nous croisons les zones de stationnement avec les arceaux à vélos publics.",
    publisher: "Producteur",
    licence: "Licence",
    updated: "Fichier du",
    realtime: "Retards et alertes",
    positions: "position des gares, en partie corrigée par nous",
    europe: "Transfrontalier",
    legal: "Mentions légales",
    legalPath: "/fr/legal-notice",
  },
  tr: {
    title: "Tarifeler",
    intro:
      "OpenWebMap'teki toplu taşıma tarifeleri bu yayıncılardan gelir. Onları tek bir tarifede birleştirir, önümüzdeki haftaların dışındaki seferleri çıkarır ve duraklar arası aktarmaları ekleriz (değiştirilmiş veriler).",
    live: "Canlı verileri filtreleyip tarifeyle eşleştiriyoruz. Düzenlenmiş canlı veriler de belirtilen lisansa tabidir.",
    method: "Bu tarifeyi nasıl oluşturuyoruz ve aynısı nasıl oluşturulur",
    odbl: "ODbL kapsamındaki veritabanları ve bunlarda yaptığımız değişiklikler bu lisansla kullanılabilir.",
    ours: "Birleştirilmiş bu tarife üzerindeki kendi haklarımız CC BY-SA 4.0 ile lisanslanmıştır. İçindeki yayıncı verileri, her biri için belirtilen lisansa tabi kalır.",
    polregio: "POLREGIO S.A. GTFS verilerini sağlar ve kullanımlarından sorumluluk kabul etmez.",
    hzpp: "Güncellemeleri her gün kontrol ediyoruz. OpenWebMap, HŽ Passenger Transport Ltd. şirketinden bağımsızdır. Uygulama veya içeriğiyle ilgili soru ve şikâyetler için OpenWebMap ile, resmî seyahat bilgileri ve ulaşımla ilgili şikâyetler için HŽ Passenger Transport Ltd. ile iletişime geçin.",
    bods: "Büyük Britanya'nın tarifeleri, Birleşik Krallık Ulaştırma Bakanlığı'nın Bus Open Data Service hizmetinden alınmıştır. Bakan, buradaki bilgilerin bütünlüğünü ve kalitesini korumaya çalışır, ancak doğruluğunu veya kalitesini garanti edemez. OpenWebMap bakanlık tarafından desteklenmez ve bakanlıkla bağlantılı değildir.",
    sharing: "Paylaşımlı bisikletler, scooterlar ve arabalar",
    sharingIntro:
      "Araçların yerleri bu yayıncılardan gelir. Yolculuklar için araçları ve iade noktalarını seçiyor, Dublin’de park bölgelerini halka açık bisiklet park yerleriyle eşleştiriyoruz.",
    publisher: "Yayıncı",
    licence: "Lisans",
    updated: "Dosya tarihi",
    realtime: "Gecikmeler ve uyarılar",
    positions: "istasyonların konumları, bir kısmını düzelttik",
    europe: "Sınır ötesi",
    legal: "Yasal bilgiler",
    legalPath: "/tr/legal-notice",
  },
  ar: {
    title: "جداول المواعيد",
    intro:
      "تأتي جداول مواعيد النقل العام في OpenWebMap من هذه الجهات الناشرة. نجمعها في جدول واحد، ونحذف الرحلات الواقعة خارج الأسابيع القادمة، ونضيف التنقلات بين المحطات (بيانات معدّلة).",
    live: "نرشّح البيانات المباشرة ونطابقها مع الجداول. وتبقى البيانات المباشرة المعدّلة خاضعة للرخصة المذكورة.",
    method: "كيف نُعدّ هذا الجدول وكيف يمكن إنشاء الجدول نفسه",
    odbl: "قواعد البيانات الخاضعة لترخيص ODbL متاحة بموجب هذا الترخيص، وكذلك تعديلاتنا عليها.",
    ours: "حقوقنا الخاصة في هذا الجدول المدمج مرخَّصة بموجب CC BY-SA 4.0، وتبقى بيانات الجهات الناشرة فيه خاضعة للترخيص المذكور لكل منها.",
    polregio: "توفّر POLREGIO S.A. بيانات GTFS ولا تتحمل مسؤولية استخدامها.",
    hzpp: "نتحقق من التحديثات يوميًا. خدمة OpenWebMap مستقلة عن HŽ Passenger Transport Ltd. للأسئلة والشكاوى حول التطبيق أو محتواه تواصل مع OpenWebMap. لمعلومات السفر الرسمية والشكاوى حول خدمات النقل تواصل مع HŽ Passenger Transport Ltd.",
    bods: "مواعيد بريطانيا العظمى مأخوذة من خدمة Bus Open Data Service التابعة لوزارة النقل البريطانية. يسعى وزير النقل إلى الحفاظ على سلامة المعلومات الموجودة فيها وجودتها، لكنه لا يستطيع ضمان دقتها أو جودتها. لا تدعم الوزارة OpenWebMap ولا تربطه بها أي صلة.",
    sharing: "الدراجات والسكوترات والسيارات المشتركة",
    sharingIntro:
      "تأتي مواقع المركبات من هذه الجهات الناشرة، ونختار المركبات ونقاط الإرجاع للرحلات. وفي دبلن نطابق مناطق الوقوف مع حوامل الدراجات العامة.",
    publisher: "الجهة الناشرة",
    licence: "الترخيص",
    updated: "تاريخ الملف",
    realtime: "التأخيرات والتنبيهات",
    positions: "مواقع المحطات، صحّحنا بعضها",
    europe: "عبر الحدود",
    legal: "إشعار قانوني",
    legalPath: "/ar/legal-notice",
  },
} as const;

/**
 * Publishers whose terms ask for their logo, not only their name, "in a clearly visible position in any
 * application" (https://www.traffic4cyprus.org.cy/pages/terms-and-conditions, read 2026-12-24): above
 * the lists, while one of their files is loaded. The picture is the web app's (apps/web/public), so
 * nothing is asked of the publisher's server.
 */
const LOGOS = [
  {
    publisher: /^CYNAP\b/,
    name: "CYNAP",
    url: "https://www.traffic4cyprus.org.cy/",
    image: "/cynap-logo.png",
    width: 218,
    height: 48,
  },
];

/**
 * Who uses its data in an app has to name it, to say that nobody vouches for the data, and to claim no
 * endorsement (UK SI 2020/749, regulation 16(3), docs/data-sources/transit.md#great-britain).
 */
const BODS = "Department for Transport, Bus Open Data Service";

/** The sentence that the Licence Mobilités gives for its article 5.4: the database and the licence, both linked. */
const mobilites = (f: CreditedFeed) =>
  `<p lang="fr">Contient des informations de ${link(f.credit, f.url)}, présentement mises à disposition aux conditions de la « ${link(f.licence ?? "", f.licenceUrl)} »</p>`;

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
  const row = ({ name, licence, url }: (typeof TIMETABLES)[number]) => ({
    credit: name,
    licence,
    licenceUrl: licenseUrl(licence),
    url,
  });
  return [
    ...TIMETABLES.map(row),
    ...POSITIONS.map((p) => ({ ...row(p), positions: true })),
    ...REALTIME.map((p) => ({ ...row(p), realtime: true })),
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
export function creditsPage(
  feeds: CreditedFeed[],
  wanted: string,
  sharing: SharingPublisher[] = [],
  realtime: {
    id: string;
    served: boolean;
    feedAgeS: number | null;
    confirmedAgeS: number | null;
  }[] = [],
): string {
  const lang = wanted
    .toLowerCase()
    .split(",")
    .map((l) => l.trim().split(/[-;]/)[0] ?? "")
    .find((l): l is keyof typeof TEXTS => Object.hasOwn(TEXTS, l));
  const locale = lang ?? "en";
  const t = TEXTS[locale];
  const region = new Intl.DisplayNames([locale], { type: "region" });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const latest = new Map<string, number>();
  const now = Date.now();
  for (const f of realtime) {
    const age = f.feedAgeS ?? f.confirmedAgeS;
    if (!f.served || age === null) continue;
    const tag = f.id.replace(/-\d+$/, "");
    latest.set(tag, Math.max(latest.get(tag) ?? 0, now - age * 1000));
  }
  const clock = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  const groups = new Map<string, CreditedFeed[]>();
  const notices = new Set<string>();
  for (const f of feeds) {
    // The import appends the English notice for older servers. Replace it only if we
    // have a translation. The fallback list already has just the publisher's name.
    const publisher = f.credit.split(" — ", 1)[0];
    const notice =
      publisher === "HŽ Passenger Transport Ltd."
        ? t.hzpp
        : publisher === "POLREGIO S.A."
          ? t.polregio
          : publisher === BODS
            ? t.bods
            : undefined;
    if (notice) notices.add(`<p>${html(notice)}</p>`);
    if (f.licence === "Licence Mobilités") notices.add(mobilites(f));
    const code = f.country?.toUpperCase() ?? "";
    const name =
      code === "EU" ? t.europe : /^[A-Z]{2}$/.test(code) ? (region.of(code) ?? code) : "";
    groups.set(name, [
      ...(groups.get(name) ?? []),
      notice && publisher ? { ...f, credit: publisher } : f,
    ]);
  }
  const note = (f: CreditedFeed) =>
    f.realtime ? ` (${t.realtime})` : f.positions ? ` (${t.positions})` : "";
  const odbl = feeds.some((f) => f.licence?.startsWith("ODbL"));
  // CC BY-SA asks it of who shares a database made from theirs, so not for alerts, which aren't in it
  const shareAlike = feeds.some((f) => !f.realtime && f.licence?.startsWith("CC BY-SA"));
  const compare = new Intl.Collator(locale).compare;
  // (a publisher with several feeds of the same licence and day: once)
  const table = (list: CreditedFeed[]) => {
    const rows = new Set(
      list
        .sort((a, b) => compare(a.credit, b.credit))
        .map((f) => {
          const liveAt = f.realtime && f.id && latest.get(f.id);
          const updated = liveAt ? new Date(liveAt).toISOString() : f.updated;
          const when =
            updated && !Number.isNaN(Date.parse(updated)) ? new Date(updated) : undefined;
          return (
            `<tr><td><bdi>${link(f.credit, f.url)}</bdi>${note(f)}</td><td>${link(f.licence ?? "", f.licenceUrl)}</td>` +
            `<td>${when ? `<time datetime="${html(updated ?? "")}">${liveAt ? `${clock.format(when)} UTC` : day.format(when)}</time>` : ""}</td></tr>`
          );
        }),
    );
    return `<table><thead><tr><th>${t.publisher}</th><th>${t.licence}</th><th>${t.updated}</th></tr></thead><tbody>\n${[...rows].join("\n")}\n</tbody></table>`;
  };
  const sections = [...groups]
    .sort(([a], [b]) => compare(a, b))
    .map(([country, list]) => `${country ? `<h2>${html(country)}</h2>\n` : ""}${table(list)}`);
  if (sharing.length) {
    const rows = sharing.map(({ name, licence, url, updated }) => ({
      credit: name,
      licence,
      licenceUrl: licenseUrl(licence),
      ...(url && { url }),
      ...(updated && { updated }),
    }));
    sections.push(`<h2 id="sharing">${t.sharing}</h2>\n<p>${t.sharingIntro}</p>\n${table(rows)}`);
  }
  const logos = LOGOS.filter((l) => feeds.some((f) => l.publisher.test(f.credit))).map(
    (l) =>
      `<a class="logo" href="${l.url}" rel="noopener noreferrer"><img src="${l.image}" alt="${l.name}" width="${l.width}" height="${l.height}" /></a>`,
  );
  return `<!doctype html>
<html lang="${locale}"${locale === "ar" ? ' dir="rtl"' : ""}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta name="robots" content="noindex" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/legal.css" />
<style>table { width: 100%; border-collapse: collapse } th, td { padding: 0.3rem 0; padding-inline-end: 1rem; text-align: start; vertical-align: top } td:first-child { overflow-wrap: anywhere } th:first-child { width: 55% } th:last-child, td:last-child { white-space: nowrap; padding-inline-end: 0 } .logo { display: inline-block; padding: 12px 16px; border-radius: 8px; background: #fff } .logo img { display: block; max-width: 100%; height: auto }</style>
<title>${t.title} · OpenWebMap</title>
</head>
<body>
<header><a class="home" href="/"><img src="/icon.svg" alt="" width="28" height="28" />OpenWebMap</a>
<nav><a href="${t.legalPath}">${t.legal}</a></nav></header>
<main>
<h1>${t.title}</h1>
<p>${t.intro} ${t.live} ${link(t.method, METHOD)}.${odbl ? ` ${licensed(t.odbl)}` : ""}${shareAlike ? ` ${licensed(t.ours)}` : ""}</p>${logos.length ? `\n<p>${logos.join(" ")}</p>` : ""}
${[...notices].join("\n")}
${sections.join("\n")}
</main>
</body>
</html>
`;
}
