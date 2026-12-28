import { describe, expect, it } from "vitest";
import { type PageReading, verified } from "../scripts/page-reading.ts";
import type { Doc } from "../src/crawl/site.ts";
import { quoteOf } from "../src/engine.ts";
import { extractHours, UNCLEAR } from "../src/extract/hours.ts";
import { extractJsonLd } from "../src/extract/jsonld.ts";
import { postcodes, signs, speaksOf, townsIn, trust, wordsIn } from "../src/extract/match.ts";
import { dishWords, everyday, mentions } from "../src/extract/mentions.ts";
import { extractMenu, isMeal, mains, outdated } from "../src/extract/menu.ts";
import { readSite, withinMs } from "../src/extract/site.ts";
import { extractTraits } from "../src/extract/traits.ts";
import { type Dish, namesPerson, type Place, QUOTE_MAX, quote } from "../src/facts.ts";

const doc = (text: string, more: Partial<Doc> = {}): Doc => ({
  url: "https://gasthof.example/",
  kind: "html",
  fetchedAt: "2026-12-24T09:00:00Z",
  sha256: "",
  title: "Gasthof",
  text,
  jsonLd: [],
  ...more,
});
const hours = (text: string, more: Partial<Doc> = {}) =>
  Object.fromEntries(
    extractHours(doc(text, more)).flatMap((f) =>
      f.type === "trait" || f.value === UNCLEAR ? [] : [[f.type, f.value]],
    ),
  );

describe("opening hours", () => {
  it("takes one day for no weekly one, and a day without times for none with the next one's", () => {
    const table = "Öffnungszeiten\nMo-Fr 9-18 Uhr\n";
    // one Saturday isn't every Saturday
    for (const said of [
      ...["Diesen Samstag geschlossen", "Kommenden Samstag 10-14 Uhr", "Deze zaterdag gesloten"],
      ...["This Saturday 10am-2pm", "Samedi prochain 10h-14h", "An diesem Wochenende 10-16 Uhr"],
      ...[
        "Nächsten Sonntag 13-18 Uhr verkaufsoffen",
        "Ce samedi 10h-14h",
        "Dieses Wochenende:\n10-16 Uhr",
      ],
    ])
      expect(hours(table + said), said).toEqual({});
    // and an event is none
    for (const said of [
      ...["Kommendes Wochenende: Flohmarkt", "Dieses Wochenende mit Live Musik"],
      "Next week we have a sale",
    ])
      expect(hours(table + said).hours, said).toBe("Mo-Fr 09:00-18:00");
    // "appointment", "rendez-vous" and "Gruppen" have an "en" in them, which joins nothing
    for (const said of [
      "Monday by appointment\nTuesday to Saturday 9am-5pm",
      "Lundi sur rendez-vous\nMardi au samedi 9h-19h",
      "Montag nur für Gruppen\nDienstag bis Sonntag 11-22 Uhr",
      "Weekdays by appointment\nWeekends 10am-4pm",
    ])
      expect(hours(`Opening hours\n${said}`).hours ?? "", said).not.toMatch(/Mo/);
    expect(
      hours("Öffnungszeiten\nMontag nach Vereinbarung, Dienstag bis Samstag 9-17 Uhr").hours,
    ).toBe("Tu-Sa 09:00-17:00");
    expect(hours("Horaires\nLundi fermé\nMardi au samedi 9h-19h").hours).toBe(
      "Mo off; Tu-Sa 09:00-19:00",
    );
    expect(
      hours("Dienstags bis samstags für Sie geöffnet\nDienstag bis Samstag 9-17 Uhr").hours,
    ).toBe("Tu-Sa 09:00-17:00");
  });

  it("gives the times behind a closed day to the others, and reads days without commas", () => {
    for (const [said, week] of [
      ["Montag Ruhetag, sonst 11-22 Uhr", "Mo off; Tu-Su 11:00-22:00"],
      ["Montags geschlossen, übrige Tage 10 bis 18 Uhr", "Mo off; Tu-Su 10:00-18:00"],
      ["Monday closed, other days 10am-6pm", "Mo off; Tu-Su 10:00-18:00"],
      ["Lundi fermé, les autres jours 10h-18h", "Mo off; Tu-Su 10:00-18:00"],
      ["Maandag gesloten, overige dagen 10.00-18.00 uur", "Mo off; Tu-Su 10:00-18:00"],
      ["Dienstag Ruhetag\n11:30-14:30 und 17:30-23:00 Uhr", undefined],
      ["Mo-Fr 9-18 Uhr\nSa Ruhetag\n12-13 Uhr", "Mo-Fr 09:00-18:00; Sa off"],
      ["Mo Di Do Fr 9-18 Uhr\nMi 9-12 Uhr", "Mo-Tu 09:00-18:00; We 09:00-12:00; Th-Fr 09:00-18:00"],
      ["Täglich: Mo-Fr 11-14 Uhr, Sa und So 12-20 Uhr", "Mo-Fr 11:00-14:00; Sa-Su 12:00-20:00"],
      ["Mo. Di. Do. 9-18 Uhr", "Mo-Tu 09:00-18:00; Th 09:00-18:00"],
      ["Mo | Di | Do 9-18 Uhr", "Mo-Tu 09:00-18:00; Th 09:00-18:00"],
      ["Mo · Di · Do 9-18 Uhr", "Mo-Tu 09:00-18:00; Th 09:00-18:00"],
      ["lundi mardi jeudi vendredi 9h-18h", "Mo-Tu 09:00-18:00; Th-Fr 09:00-18:00"],
      ["Freitag und Samstag\n11:30-14 Uhr und 17-23 Uhr", "Fr-Sa 11:30-14:00,17:00-23:00"],
      ["Friday & Saturday\n11:30-14:00 and 17:00-23:00", "Fr-Sa 11:30-14:00,17:00-23:00"],
      // (a day by appointment, or without times)
      ["Mo n. V. Di-Fr 9-17 Uhr", "Tu-Fr 09:00-17:00"],
      ["Mo n.V., Di-Fr 9-17 Uhr", "Tu-Fr 09:00-17:00"],
      ["Mo: - Di: 9-17 Uhr Mi: 9-17 Uhr", "Tu-We 09:00-17:00"],
      ["Montag zu, Di-So 11-22 Uhr", "Tu-Su 11:00-22:00"],
      // (from Monday to Friday, or not on Mondays?)
      ["Montag: - Freitag: 9-17 Uhr", undefined],
      // (columns: which times are whose, a text doesn't say)
      ["Mo Di Mi\n9-18 Uhr 9-12 Uhr 14-18 Uhr", undefined],
    ])
      expect(hours(`Öffnungszeiten\n${said}`).hours, said).toBe(week);
    expect(hours("Öffnungszeiten Montag - Freitag\n9-18 Uhr").hours).toBe("Mo-Fr 09:00-18:00");
    expect(hours("Geöffnet: Montag bis Samstag\n10 - 19 Uhr").hours).toBe("Mo-Sa 10:00-19:00");
  });

  it("says every day only where the page does", () => {
    for (const said of [
      ...["Heute geöffnet 10-18 Uhr", "Opening hours today: 9am - 5pm", "Geöffnet: 10-18 Uhr"],
      ...["Öffnungszeiten: werktags 9-18 Uhr", "Das Sekretariat ist von 8 bis 12 Uhr geöffnet"],
      "Öffnungszeiten Parkhaus\nKulturtarif: ab 19:00 2.- Euro",
    ])
      expect(hours(said), said).toEqual({});
    expect(hours("Öffnungszeiten\nMo:12:00 bis 18:00 Uhr\nDi:9:00 bis 18:00 Uhr")).toEqual({
      hours: "Mo 12:00-18:00; Tu 09:00-18:00",
    });
    // (news with a date is no part of the table)
    expect(
      hours("Öffnungszeiten\nMo-Fr 9-18 Uhr\nWir öffnen am Mittwoch, den 07.01.2027 neu"),
    ).toEqual({ hours: "Mo-Fr 09:00-18:00" });
    // this weekend isn't every weekend
    for (const said of [
      ...["Dieses Wochenende geschlossen", "Nächstes Wochenende 10-16 Uhr", "closed this weekend"],
      ...[
        "verlängertes Wochenende 10-16 Uhr",
        "dit weekend gesloten",
        "le week-end prochain fermé",
      ],
    ])
      expect(hours(`Öffnungszeiten\nMo-Fr 9-18 Uhr\n${said}`), said).toEqual({});
    // and a day whose times we can't read doesn't get the next line's
    for (const said of ["von 7 Uhr morgens bis 18 Uhr", "24 Stunden", "rund um die Uhr"])
      expect(hours(`Öffnungszeiten\nMo-Fr ${said}\nSa 8-12 Uhr`), said).toEqual({});
    expect(hours("Öffnungszeiten\nMontag bis Freitag (werktags) 9-18 Uhr")).toEqual({
      hours: "Mo-Fr 09:00-18:00",
    });
    expect(hours("Täglich geöffnet von 10-22 Uhr")).toEqual({ hours: "Mo-Su 10:00-22:00" });
    expect(hours("Opening hours\nWeekdays 9am-5pm\nWeekends 10am-4pm")).toEqual({
      hours: "Mo-Fr 09:00-17:00; Sa-Su 10:00-16:00",
    });
    expect(hours("Horaires: en semaine 9h-18h")).toEqual({ hours: "Mo-Fr 09:00-18:00" });
    expect(hours("Öffnungszeiten\nMo-Fr 9-18 Uhr\nam Wochenende 10-16 Uhr")).toEqual({
      hours: "Mo-Fr 09:00-18:00; Sa-Su 10:00-16:00",
    });
  });

  it("waits for new hours until their day has come", () => {
    const soon = (since: string, fetchedAt: string) =>
      hours(`Neue Öffnungszeiten ab ${since}\nMo-Fr 9-18 Uhr`, { fetchedAt });
    const table = { hours: "Mo-Fr 09:00-18:00" };
    expect(soon("April 2026", "2026-01-10T10:00:00Z")).toEqual({});
    expect(soon("April 2026", "2026-04-01T10:00:00Z")).toEqual(table);
    expect(soon("28. Dezember 2026", "2026-12-24T10:00:00Z")).toEqual({});
    expect(soon("1. März 2026", "2026-12-24T10:00:00Z")).toEqual(table);
  });

  it("reads a table, one day or several per line", () => {
    expect(
      hours(
        "Öffnungszeiten\nMontag Ruhetag\nDi. - Fr.: 11:30 - 14 Uhr & 17 – 22 Uhr\nSa 17:00-0:30\nSonn- und Feiertags geschlossen",
      ),
    ).toEqual({ hours: "Mo off; Tu-Fr 11:30-14:00,17:00-22:00; Sa 17:00-00:30; Su off; PH off" });
    expect(hours("Opening hours\nMonday\n04:00 PM – 11:00 PM\nTuesday\n4 PM – 12 AM")).toEqual({
      hours: "Mo 16:00-23:00; Tu 16:00-24:00",
    });
    expect(hours("Openingstijden: dagelijks van 9 tot 17 uur")).toEqual({
      hours: "Mo-Su 09:00-17:00",
    });
  });

  it("adds lunch and dinner given for different days", () => {
    expect(
      hours("Öffnungszeiten\nDienstag — Freitag\n12.00 — 15.00\nDienstag — Samstag\n17.00 — 22.00"),
    ).toEqual({ hours: "Tu-Fr 12:00-15:00,17:00-22:00; Sa 17:00-22:00" });
  });

  it("reads the kitchen's hours: on a day's line, under the table, or on their own", () => {
    expect(hours("Öffnungszeiten\nMo.-Sa.: 11:30-23:00 Uhr (Küche bis 21 Uhr)")).toEqual({
      hours: "Mo-Sa 11:30-23:00",
      kitchen: "Mo-Sa 11:30-21:00",
    });
    expect(
      hours("Öffnungszeiten\nMontag bis Samstag 8–18 Uhr\nSonntag 9–18 Uhr\nKüche 9–16 Uhr"),
    ).toEqual({ hours: "Mo-Sa 08:00-18:00; Su 09:00-18:00", kitchen: "Mo-Su 09:00-16:00" });
    expect(hours("Küchenzeiten:\nDienstag - Sonntag\n11:30 Uhr - 14:00 Uhr")).toEqual({
      kitchen: "Tu-Su 11:30-14:00",
    });
  });

  it("copes with columns glued together and 'until' without a start", () => {
    expect(
      hours("Öffnungszeiten\nDienstag – Sonntag10:00 – 24:00\nWarme Küche11:00 – 21:00"),
    ).toEqual({ hours: "Tu-Su 10:00-24:00", kitchen: "Tu-Su 11:00-21:00" });
    expect(
      hours(
        "Öffnungszeiten\nSonntag bis Donnerstag\n10.00 bis 24.00 Uhr\nFreitag und Samstag bis 01:00 Uhr",
      ),
    ).toEqual({ hours: "Mo-Th 10:00-24:00; Fr-Sa 10:00-01:00; Su 10:00-24:00" });
  });

  it("leaves holidays, phone hours and tables it doesn't understand alone", () => {
    expect(hours("Öffnungszeiten an Weihnachten\n24.12. 10-14 Uhr")).toEqual({});
    expect(hours("Öffnungszeiten\nTelefonisch erreichbar Mo-Fr 8-20 Uhr")).toEqual({});
    expect(hours("Öffnungszeiten\nMo - Mi\nGeschlossen\nDo - Fr\nSa\nSo\n10:00 - 15:00")).toEqual(
      {},
    );
    expect(hours("Wir waren am Montag von 10 bis 12 Uhr beim Markt.")).toEqual({});
  });

  it("takes no table that isn't every week's, or not every day's", () => {
    const daily = ["Täglich 10-22 Uhr", "Dienstag bis Sonntag 10-22 Uhr", "Daily 10:00-22:00"];
    for (const table of daily) {
      expect(hours(`Öffnungszeiten\n${table}`), table).not.toEqual({});
      for (const but of [
        ...["außer Montag", "ausser montags", "except Monday", "behalve maandag", "sauf lundi"],
        ...["(nicht am Dienstag)", "April bis Oktober", "von Mai bis September", "May to October"],
        ...["jeden 1. Sonntag im Monat", "alle 14 Tage", "nur in geraden Wochen", "Hochsaison"],
      ])
        for (const text of [`${table} ${but}`, `${table}\n${but}`, `${but}\n${table}`])
          expect(hours(`Öffnungszeiten\n${text}`), text).toEqual({});
    }
    // what only the holidays are kept from, or what began long ago, is every week's
    for (const but of ["(außer Feiertage)", "außer an Feiertagen", "except public holidays"])
      expect(hours(`Öffnungszeiten\nMo-So 10:00-22:00 ${but}`).hours, but).toMatch(
        /^Mo-Su 10:00-22/,
      );
    for (const since of [
      ...["ab Januar 2026", "ab 1. Januar 2026", "seit dem 1. Mai 2025", "from March 2026"],
      ...["ab 10. März 2026:", "gültig ab 1. März 2026", "Stand: Januar 2026"],
    ])
      for (const text of [`${since}\nMo-So 10:00-22:00`, `\nMo-So 10:00-22:00\n${since}`])
        expect(hours(`Neue Öffnungszeiten ${text}`), text).toEqual({ hours: "Mo-Su 10:00-22:00" });
    for (const later of [
      ...["ab Januar 2027", "ab 1. März 2027", "ab April", "ab April 2026 bis Oktober"],
      ...["ab Mai", "im Mai", "ab Mai 2027", "bis Ende Mai", "from May"],
    ])
      expect(hours(`Neue Öffnungszeiten ${later}\nMo-So 10:00-22:00`), later).toEqual({});
  });

  it("takes one closed day under a table for the days as the exception", () => {
    for (const all of ["Täglich", "Montag bis Sonntag", "Mo-So"])
      expect(hours(`Öffnungszeiten\n${all} 10-22 Uhr\nDienstag Ruhetag`), all).toEqual({
        hours: "Mo 10:00-22:00; Tu off; We-Su 10:00-22:00",
      });
  });

  it("takes no hours if a day has two sorts of them, or half a day is closed", () => {
    for (const table of ["Täglich 11-23 Uhr", "Mo-So 11:30-14 Uhr & 17-23 Uhr", "Di-So 11-22 Uhr"])
      for (const but of [
        ...[
          "Sonntag Abend geschlossen",
          "Samstag Mittag geschlossen",
          "Mittwochnachmittag geschlossen",
        ],
        ...["Mittwoch Nachmittag geschlossen", "Sonntag 12-20 Uhr", "Sonntag bis 21 Uhr"],
        ...["Fr. und Sa. bis 1 Uhr", "(Fr & Sa bis 24 Uhr)"],
      ])
        expect(hours(`Öffnungszeiten\n${table}\n${but}`), `${table} ${but}`).toEqual({});
    // nor out of a second table on that page
    expect(
      hours(
        "Öffnungszeiten\nTäglich 11-23 Uhr\nSonntag 12-20 Uhr\nDie Bar ist im Hof und hat für alle eine lange Theke.\nImpressum\nÖffnungszeiten\nTäglich 11-23 Uhr",
      ),
    ).toEqual({});
    // but what is closed in between is said already, and another house has its own table
    expect(hours("Öffnungszeiten\nMo-Fr 9-12 Uhr, nachmittags geschlossen")).toEqual({
      hours: "Mo-Fr 09:00-12:00",
    });
    expect(
      hours("Öffnungszeiten\nMo-Sa 16-24 Uhr\nWeinstube\nMontag\n16-20 Uhr\nDienstag\n17-20 Uhr"),
    ).toEqual({ hours: "Mo-Sa 16:00-24:00" });
    // and a kitchen's two tables are nobody's opening hours
    expect(
      hours("Küchenzeiten\nMo-Fr 8-11 Uhr\nDi-Fr 12-14 Uhr\nKüche Di-Fr 12-14 Uhr").hours,
    ).toBe(undefined);
  });

  it("reads schema.org's hours however they are written", () => {
    const ld = (o: object) =>
      extractJsonLd(doc("", { jsonLd: [JSON.stringify(o)] })).map((f) => "value" in f && f.value);
    expect(ld({ openingHours: ["Mo-Fr 11:30-14:00", "Mo-Fr 17:00-22:00"] })).toEqual([
      "Mo-Fr 11:30-14:00,17:00-22:00",
    ]);
    const spec = (opens: string, closes: string) => ({
      openingHoursSpecification: [{ dayOfWeek: "Monday", opens, closes }],
    });
    expect(ld(spec("11:00 AM", "9:00 PM"))).toEqual(["Mo 11:00-21:00"]);
    expect(ld(spec("12:00 PM", "12:00 AM"))).toEqual(["Mo 12:00-24:00"]);
    expect(ld(spec("T09:00:00", "18:00:00+01:00"))).toEqual(["Mo 09:00-18:00"]);
    // twenty-two hours, times that are none
    for (const [a, b] of [
      ["11:00", "09:00"],
      ["25:00", "27:00"],
      ["11 Uhr", "20 Uhr"],
      ["13:00 PM", "15:00 PM"],
    ] as const)
      expect(ld(spec(a, b)), a).toEqual([]);
    // (more than fits into one call)
    const many = Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [`k${i}`, {}]));
    expect(ld(many)).toEqual([]);
  });

  it("knows which half of the day an hour is in, or takes none", () => {
    for (const [span, value] of [
      ["5-11pm", "17:00-23:00"],
      ["11-3pm", "11:00-15:00"],
      ["11am-3pm", "11:00-15:00"],
      ["9am-5", "09:00-17:00"],
      ["9am to 5pm", "09:00-17:00"],
      ["9-17", "09:00-17:00"],
      ["17-23", "17:00-23:00"],
      ["18-2 Uhr", "18:00-02:00"],
    ])
      expect(hours(`Opening hours\nMon-Sun ${span}`), span).toEqual({ hours: `Mo-Su ${value}` });
    for (const span of ["9 to 5", "9-5", "10 - 6", "11:00-10:00"])
      expect(hours(`Opening hours\nMon-Sun ${span}`), span).toEqual({});
  });

  it("reads 'including Sunday' written in one word", () => {
    expect(hours("Öffnungszeiten\nMo bis einschl.Sonntag 10-18 Uhr")).toEqual({
      hours: "Mo-Su 10:00-18:00",
    });
  });

  it("takes schema.org's hours, if there is one set and it can be true", () => {
    const ld = (spec: object) =>
      extractJsonLd(doc("", { jsonLd: [JSON.stringify({ "@graph": [spec] })] })).map((f) =>
        f.type === "trait" ? "" : f.value,
      );
    const days = ["Tuesday", "https://schema.org/Wednesday"];
    expect(
      ld({ openingHoursSpecification: { dayOfWeek: days, opens: "17:00", closes: "00:00" } }),
    ).toEqual(["Tu-We 17:00-24:00"]);
    expect(ld({ openingHours: ["Mo-Fr 09:00-18:00", "Sa 09:00-14:00"] })).toEqual([
      "Mo-Fr 09:00-18:00; Sa 09:00-14:00",
    ]);
    expect(
      ld({ openingHoursSpecification: { dayOfWeek: days, opens: "05:30", closes: "11:00" } }),
    ).toEqual([]);
    expect(extractJsonLd(doc("", { jsonLd: ["{broken"] }))).toEqual([]);
  });
});

describe("menus", () => {
  const menu = doc(
    `Speisekarte
Vorspeisen
Flädlesuppe 4,90 €
Hauptgerichte
12. Käsespätzle (a,c,g) 12,90 €
mit Röstzwiebeln
Zwiebelrostbraten 24,50 €
Vegane Maultaschen 13,50 €
Schnitzel mit Pommes 15,90 €
Getränke
Apfelschorle 0,5 l 4,20 €
Cappuccino 3,40 €
Gutschein 50,00 €`,
    { url: "https://gasthof.example/speisekarte" },
  );

  it("trusts one line only where a PDF's names and prices came apart", () => {
    const names = (text: string, kind: Doc["kind"]) =>
      extractMenu(doc(text, { kind, url: "https://sushi.example/karte.pdf" }))
        .filter((d) => !d.apart)
        .map((d) => d.name);
    const lines = [
      "Tuna Platte 19,00 €",
      "Mix Platte 28,00 €",
      "Ebi Platte 6,80 €",
      "Unagi Platte 8,00 €",
    ];
    const text = (foot: string) =>
      ["Speisekarte", "Hauptgerichte", ...lines, "Gekochter Tofu", "5,50 €", foot, "5,70 €"].join(
        "\n",
      );
    const sure = ["Tuna Platte", "Mix Platte", "Ebi Platte", "Unagi Platte"];
    // (the address at the foot of the page "costs" 5.70: whose is the 5.50?)
    expect(names(text("W W W.SUSHI - KARTE . D E"), "pdf")).toEqual(sure);
    for (const foot of ["https://sushi.example", "gasthof-linde.de", "Mail: info@linde.example"])
      expect(names(text(foot), "pdf"), foot).toEqual(sure);
    expect(names(text("https://sushi.example"), "html")).toEqual([...sure, "Gekochter Tofu"]);
    expect(names(text("Sojabohnen"), "pdf")).toEqual([...sure, "Gekochter Tofu", "Sojabohnen"]);
  });

  it("takes no side dish and no scrap for what a main dish costs", () => {
    const names = ["Süßkartoffel-Fritten", "nach", "Burger mit Pommes", "Schnitzel", "Rostbraten"];
    const text = `Speisekarte\nHauptgerichte\n${names.map((n, i) => `${n} ${9 + i},90 €`).join("\n")}`;
    const dishes = extractMenu(doc(text, { url: "https://gasthof.example/speisekarte" }));
    expect(mains(dishes).map((d) => d.name)).toEqual([
      "Burger mit Pommes",
      "Schnitzel",
      "Rostbraten",
    ]);
  });

  it("tells a meal with chips from chips, and a pudding from a main dish", () => {
    const read = (names: string[]) => {
      const text = `Speisekarte\nHauptgerichte\n${names.map((n, i) => `${n} ${9 + i},90 €`).join("\n")}`;
      const dishes = extractMenu(doc(text, { url: "https://gasthof.example/speisekarte" }));
      expect(dishes).toHaveLength(names.length);
      return mains(dishes).map((d) => d.name);
    };
    const meals = ["Steak frites", "Moules frites", "Currywurst Pommes", "Schnitzel Pommes"];
    expect(read(meals)).toEqual(meals);
    expect(
      read([
        ...["GOLDFRITTEN GROSS", "Süßkartoffel-Fritten mit Cheddarcreme", "Parmesan Trüffel Fries"],
        ...["Apfelküchle", "Kaiserschmarrn", "Ponzu-Sauce", "Gemischter Salat"],
        "Süßkartoffel-Fritten mit Knoblauch, Hartkäse & Schnittlauch",
      ]),
    ).toEqual([]);
  });

  it("takes one day's or one week's price for no price of every day", () => {
    const read = (text: string, path = "/speisekarte") =>
      extractMenu(doc(`Speisekarte\n${text}`, { url: `https://gasthof.example${path}` })).map(
        (d) => [d.name, d.course],
      );
    const four = "Linsen 8,50 €\nGulasch 8,50 €\nCurry 8,50 €\nLasagne 8,50 €";
    const all = (course: string) =>
      ["Linsen", "Gulasch", "Curry", "Lasagne"].map((name) => [name, course]);
    for (const heading of [
      "Montag",
      "DIENSTAG, 22.12.2026",
      "Montags ab 11:30 Uhr",
      "Tuesday",
      "Wochenkarte vom 21.12. - 27.12.2026",
      "Mittagstisch von Montag den 30.11.2026 bis Freitag den 04.12.2026",
    ])
      expect(read(`${heading}\n${four}`), heading).toEqual(all("special"));
    expect(read(four, "/karte_kw52.pdf")).toEqual(all("special"));
    // (these are the opening hours)
    for (const heading of [
      "Montag\n11.30 - 14.00 Uhr\n17.00 - 22.00 Uhr",
      "Montag\nRuhetag",
      "Montag\nDienstag\n11.30 - 14.00 Uhr\n17.00 - 22.00 Uhr",
      "Montag bis Freitag",
      "Karte: mittags von 11.30 bis 14.30 Uhr und abends von 17.00 bis 21.00 Uhr",
    ])
      expect(read(`${heading}\n${four}`), heading).toEqual(all("other"));
    // (and the next heading is for every day again)
    expect(
      read(`Montag\nLinsen 8,50 €\nHauptgerichte\n${four}\nRostbraten 24,50 €`).at(-1),
    ).toEqual(["Rostbraten", "main"]);
    expect(read(`Jeder BURGER nur 10,90 €\n${four}`)[0]).toEqual(["Jeder BURGER nur", "special"]);
  });

  it("takes pork for no wine, and a wine list for drinks", () => {
    const four = "Schnitzel 12,90 €\nBraten 12,90 €\nHaxe 12,90 €\nRoulade 12,90 €";
    const read = (text: string, file: string) =>
      extractMenu(doc(text, { url: `https://gasthof.example/speisekarte/${file}` })).map(
        (d) => d.course,
      );
    expect(read(`Karte\nVom Schwein\n${four}`, "Karte.pdf")).toEqual(Array(4).fill("main"));
    const wines = "Domaine Huet 80 €\nBarbou 95 €\nRiffault 79 €\nKollwentz 98 €";
    expect(read(`Rot\n${wines}`, "Weinkarte.pdf")).toEqual(Array(4).fill("drink"));
  });

  it("tells what costs that much at lunchtime only", () => {
    const read = (text: string, path = "/speisekarte") =>
      extractMenu(doc(text, { url: `https://gasthof.example${path}` })).map((d) => d.course);
    const four = "Linsen 8,50 €\nGulasch 8,50 €\nCurry 8,50 €\nLasagne 8,50 €";
    const all = (course: string) => Array(4).fill(course);
    for (const heading of [
      "Mittags-Menü\nMontag bis Freitag von 11:30 - 14:30",
      "Mittagstisch / Business Lunch",
      "MITTAGSKARTE",
      "Lunch specials",
      "Menu du midi",
      "HAUPTGERICHTE MITTAGS",
    ])
      expect(read(`Willkommen\n${heading}\n${four}`), heading).toEqual(all("lunch"));
    for (const path of ["/uploads/mittagstisch.pdf", "/karte?menu=mittags-menu", "/lunch"])
      expect(read(`Karte\n${four}`, path), path).toEqual(all("lunch"));
    for (const line of [
      "mittags von 11.30 bis 14.30 Uhr, abends von 17.00 bis 22.00 Uhr",
      "Nachmittag ab 15 Uhr",
      "Lunch & Dinner",
    ])
      expect(read(`Karte\n${line}\n${four}`), line).toEqual(all("other"));
    expect(read(`Karte\nBrunch 10 - 14 Uhr\n${four}`)).toEqual(all("breakfast"));
    expect(read(`Karte\n${four}`, "/lunch-dinner")).toEqual(all("other"));
    // (the menu's tabs, and then its first part)
    const tabs = `Karte\nMittagsmenü\nVorspeisen\nHauptspeisen\nDesserts\nGetränke\nDienstag bis Freitag 11:30-14:30 (nur werktags)\nDazu gibt es eine Tagessuppe\nBeilage: Reis\n${four}`;
    expect(read(tabs)).toEqual(all("lunch"));
    // (when the kitchen or the house is open says nothing about lunch)
    for (const hours of [
      "Warme Küche 11:30 - 14:00 Uhr",
      "Dienstag bis Sonntag\n11:30 - 14:30 Uhr\nund\n17:30 - 22:00 Uhr",
      "Öffnungszeiten\nDi - Fr 11:00 - 14:00 Uhr\nSpeisekarte",
      "Mittagsmenü\nÖffnungszeiten\nDi - Fr 11:00 - 14:00 Uhr\nSpeisekarte",
      "Sonntag 10 - 14 Uhr",
      "Open 11am - 3pm\nMonday closed\nMenu",
    ])
      expect(read(`Gasthof\n${hours}\n${four}`), hours).not.toContain("lunch");
    const midi = `Carte\nMidi du lundi au vendredi 11h30 - 14h\nLasagne 9,90 €\nPoulet 10,90 €\nPlats\nRisotto 19,00 €\nBavette 24,00 €`;
    expect(read(midi)).toEqual(["lunch", "lunch", "main", "main"]);
    // ("Mittags" with its hours is a heading, and so are hours alone where "Abends" follows)
    for (const noon of [
      ...["Mittags 11:30 - 14:00 Uhr", "Mittags von 11.30 bis 14.00 Uhr", "Service midi 12h - 14h"],
      "Montag bis Freitag 11:30 - 14:00 Uhr",
    ]) {
      const both = `Karte\n${noon}\n${four}\nAbends\nRostbraten 24,90 €\nZander 26,90 €`;
      expect(read(both), noon).toEqual([...all("lunch"), "dinner", "dinner"]);
    }
    for (const evening of [
      ...["Abends Di - Sa 17:30 - 22:00 Uhr", "Abends von Dienstag bis Samstag", "Abendkarte"],
      ...["Abends: Di - Sa ab 17:30 Uhr", "Abends (Di-Sa 17:30-22 Uhr)", "Abends à la carte"],
      ...["Am Abend servieren wir", "Evenings from Tuesday to Saturday", "Tous les soirs"],
      ...["Di - Sa 17:00 - 22:00 Uhr", "Von Dienstag bis Samstag ab 17:30 Uhr"],
      ...["Wo - zo vanaf 17 uur", "Daily from 5 pm", "Du mardi au samedi à partir de 18h"],
      ...["Di - Sa ab 17 Uhr", "Täglich ab 17 Uhr", "Warme Küche ab 17:30 Uhr"],
      ...["ab 17:00 bis 22:00 Uhr"],
      ...["Ab 17 Uhr", "Ab 17:30 Uhr servieren wir", "From 5 pm", "Dinerkaart", "Für den Abend"],
    ]) {
      const both = `Karte\nMo - Fr 11:30 - 14:00 Uhr\n${four}\n${evening}\nRostbraten 24,90 €\nZander 26,90 €`;
      expect(read(both).slice(0, 5), evening).toEqual([...all("lunch"), "dinner"]);
    }
    // (the evening's parts are the evening's too, and the usual menu is for everybody)
    const partsOf = (heading: string) =>
      read(
        `Karte\nMittagstisch\n${four}\n${heading}\nVorspeisen\nBruschetta 7,50 €\nHauptgerichte\nRostbraten 24,90 €`,
      ).slice(4);
    expect(partsOf("Abendkarte")).toEqual(["starter", "dinner"]);
    expect(partsOf("Speisekarte")).toEqual(["starter", "main"]);
    const usual = `Karte\nMittagstisch\n${four}\nHauptgerichte\nRumpsteak 25,90 €\nAbendkarte\nRostbraten 24,90 €`;
    expect(read(usual).slice(4)).toEqual(["main", "dinner"]);
    expect(read(`Karte\nAbendkarte\n${four}`)).not.toContain("dinner");
    const open = `Karte\nMo - Fr 11:30 - 14:00 Uhr\nHauptgerichte\n${four}\nAbends bitten wir um Reservierung`;
    expect(read(open)).not.toContain("lunch");
    // (soups in front are the lunch menu's own)
    const soups = `Karte\nMittagskarte 11:30 - 14:00 Uhr\nSuppen\nBrühe 4,90 €\nGulaschsuppe 5,90 €\nTomatensuppe 5,50 €\nHauptgerichte\nLinsen 8,50 €`;
    expect(read(soups).at(-1)).toBe("lunch");
    for (const usual of ["Hauptgerichte", "Unsere Speisekarte", "Diner", "Nos plats"])
      expect(
        read(`Karte\nMittagstisch 11:30 - 14:00 Uhr\n${four}\n${usual}\nRostbraten 24,50 €`).at(-1),
        usual,
      ).not.toBe("lunch");
    // (then comes the usual menu; a lunch menu with its hours has parts of its own)
    expect(read(`Karte\nMittagstisch\n${four}\nHauptgerichte\nRostbraten 24,50 €`).at(-1)).toBe(
      "main",
    );
    const parts = `Karte\nMittagstisch 11:30 - 14:00 Uhr\n${four}\nCurry\nChicken Korma 9,50 €\nVorspeisen\nBruschetta 7,50 €\nHauptgerichte\nRostbraten 24,50 €`;
    expect(read(parts).slice(4)).toEqual(["lunch", "starter", "main"]);
    // (hours right below the heading for lunch are when it is open, and so are two lines of them on
    // a page that only links to its lunch menu; what names the evening begins it)
    const open2 = "Mo - Fr 11:30 - 14:00 Uhr";
    for (const hours of ["Di - Sa ab 17 Uhr", "Mo - Sa 17:30 - 22:00 Uhr", "17:30 - 22:00 Uhr"]) {
      const both = `${open2}\n${hours}`;
      const links = "Start\nMittagstisch\nSpeisekarte\nKontakt\nGasthof";
      for (const top of [`Karte\nMittagstisch\n${hours}`, `Karte\nMittagstisch\n${both}`])
        expect(read(`${top}\n${four}`), top).toEqual(all("lunch"));
      for (const top of [`${links}\n${both}`, `Gasthof\n${both}`])
        for (const end of ["", `\n${both}\nImpressum`])
          expect(read(`${top}\nHauptgerichte\n${four}${end}`), top + end).toEqual(all("main"));
    }
    for (const [noon, evening] of [
      ["Lunch", "Dinner"],
      ["Mittagstisch:", "Abendessen:"],
      ["Mittagstisch", "Abendkarte"],
    ])
      expect(
        read(
          `Gasthof\n${noon} 11:30 - 14:00 Uhr\n${evening} 17:30 - 22:00 Uhr\nHauptgerichte\n${four}`,
        ),
        noon,
      ).toEqual(all("main"));
    for (const evening of ["Abendkarte ab 17:30 Uhr", "Dinner from 5 pm", "Le soir dès 18h"]) {
      const board = `Karte\nMittagstisch\n${open2}\nWechselnde Gerichte, siehe Aushang`;
      expect(read(`${board}\n${evening}\n${four}`), evening).toEqual(all("dinner"));
    }
    // ("16 - 6 Lachs Maki" has its number and how many)
    const maki = "16 - 6 Lachs Maki\n7,90 €\n17 - 6 Thunfisch Maki\n8,90 €";
    expect(read(`Karte\nMittagstisch\n${four}\n${maki}`)).not.toContain("dinner");
    for (const event of ["Freitag ab 19 Uhr Livemusik", "Täglich ab 17 Uhr Happy Hour"])
      expect(read(`Karte\nMittagstisch\n${four}\n${event}\nRostbraten 24,90 €`)).not.toContain(
        "dinner",
      );
    // (one of the menu's tabs)
    expect(read(`Start\nMittags\nPizza\nPasta\nSalate\nKontakt\nPizza\n${four}`)).toEqual(
      all("main"),
    );
    // (a link to it above everything)
    const far = `Karte\nMittagstisch\n${"Ein Satz über uns\n".repeat(12)}${four}`;
    expect(read(far)).not.toContain("lunch");
  });

  it("doesn't call a dish vegan that says it isn't", () => {
    const menu = (...names: string[]) =>
      extractMenu(
        doc(`Speisekarte\nHauptgerichte\n${names.map((n) => `${n} 12,00 €`).join("\n")}`, {
          url: "https://gasthof.example/karte",
        }),
      ).map((d) => [d.vegan, d.vegetarian]);
    const no = [
      ...["Falafel Bowl (nicht vegan)", "Falafel Teller not vegan", "Linsenbowl niet vegan"],
      ...["Linsencurry non vegan", "Gemüsecurry leider nicht vegan möglich"],
      ...["Linseneintopf (nicht vegetarisch)", "Nudelpfanne vegan: nein"],
      ...["Linsentopf weder vegan noch glutenfrei", "Bohnentopf vegan nicht möglich"],
      ...["Erbsensuppe (vegan? nein)", "Gemüsecurry (nicht für Vegetarier geeignet)"],
      ...["Linsensuppe, nicht für Veganer geeignet", "Potato curry – not suitable for vegetarians"],
      ...["Lentil curry, not entirely vegan", "Groentecurry (niet geschikt voor vegetariërs)"],
      ...["Curry (ne convient pas aux végétariens)", "Reis, kein Gericht für Veganer"],
      ...["Bohnen nicht vollständig vegan", "Kürbis nicht 100% vegan", "Bowl vegan leider nicht"],
      ...["Nudeln vegan auf Wunsch nicht möglich", "Maultaschen vegan nicht lieferbar"],
      ...["Burger (cannot be made vegan)", "Lentil pie isn't vegan", "Dal can’t be made vegan"],
      ...["Kürbissuppe, nichts für Vegetarier", "Reispfanne vegan? Leider nein"],
      ...["Gemüsepfanne vegan (nicht möglich)", "Ofenkartoffel vegan gibt es leider nicht"],
      ...["Bratlinge ohne vegane Option", "Wok fast vegan", "Quiche sans option végétarienne"],
      ...[
        "Risotto vegan niet beschikbaar",
        "Lasagne vegane Variante ausverkauft",
        "Chili teilweise vegan",
      ],
      ...["Paella vegan/vegetarisch: nein", "Tarte vegan ✗", "Couscous vegan wird nicht angeboten"],
      ...["Ravioli weder glutenfrei noch vegan", "Tofu für Vegetarier nicht geeignet"],
      ...["Quiche teils vegan", "Pizza ✗ vegan", "Auflauf vegan und glutenfrei nicht möglich"],
      // (the marks stand in front)
      ...["Rumpsteak ✓ glutenfrei ✗ vegan", "Scharfe Suppe ✗ vegan"],
      ...["Dal ❌ nicht vegan ❌ nicht glutenfrei", "Tajine ✅ glutenfrei ❌ rein vegan"],
      ...["Dal ✕ vegan", "Tajine 🚫 vegan", "Wok × vegan", "Bowl ❌ (vegan)", "Suppe ❎ vegan"],
    ];
    expect(menu(...no)).toEqual(no.map(() => [false, false]));
    expect(
      menu(
        ...["Linsen vegetarisch, nicht vegan", "Lasagne vegetarian non-vegan"],
        ...["Veganes Curry", "Bowl vegan, nicht scharf", "Reis vegan", "Suppe auch noch vegan"],
        ...["Dal nicht nur vegan, auch gut", "Wok vegan nicht scharf", "Pilze nicht scharf vegan"],
        ...["Brownie no added sugar vegan", "Kuchen nicht glutenfrei, vegan"],
        ...["Bowl weder scharf noch fettig, aber vegan", "Eintopf vegan ✓"],
        // (only the vegan one isn't possible)
        ...["Pizza vegetarisch, vegan nicht möglich", "Salat vegan, glutenfrei nicht möglich"],
        ...["Bowl vegan ✓ scharf ✗", "Wok ✗ scharf ✓ vegan"],
      ),
    ).toEqual([
      [false, true],
      [false, true],
      ...Array(11).fill([true, true]),
      [false, true],
      ...Array(3).fill([true, true]),
    ]);
  });

  it("doesn't take a closed noon for a lunch menu", () => {
    for (const shut of [
      "Mittag geschlossen",
      "Mittag Mo Ruhetag",
      "Mittagstisch (geschlossen)",
      "Mittagstisch zur Zeit geschlossen",
      "Mittagstisch im Januar geschlossen",
      "Mittagstisch wegen Umbau geschlossen",
      "Mittagstisch (heute geschlossen)",
      ...["Mittagstisch bis 6.1. geschlossen", "Mittagstisch ab 24.12. geschlossen"],
      ...["Mittagstisch vom 1.1. bis 31.1. geschlossen"],
      ...["Mittagstisch wegen Veranstaltung geschlossen"],
    ]) {
      const text = `Karte\n${shut}\nRostbraten 24,50 €\nZanderfilet 21,50 €\nLammhaxe 23,50 €\nRumpsteak 26,50 €\nGulasch 18,50 €`;
      const courses = extractMenu(doc(text, { url: "https://gasthof.example/karte" }));
      expect(courses.length, shut).toBeGreaterThan(0);
      expect(
        courses.map((d) => d.course),
        shut,
      ).not.toContain("lunch");
    }
  });

  it("never takes a lunch menu's price for the evening's, nor the other way round", () => {
    const noon = [
      ...["Mittagstisch", "Mittagskarte Mo - Fr 11:30 - 14:30 Uhr", "Lunch 12:00 - 14:00"],
      ...["Lunchmenü", "Lunchangebote", "Quick Lunch", "Formule déjeuner"],
      ...["Mittag", "Déjeuner", "Middagmenu", "Mittag 11:30 - 14:00 Uhr"],
      ...["Mittag von 11:30 bis 14 Uhr", "Speisekarte (mittags)", "La carte du midi"],
      ...["Unser Mittagstisch\nMo - Fr 11:30 - 14:00 Uhr", "Mittags 11:30 - 14:00 Uhr"],
      ...["Mo - Fr 11:30 - 14:00 Uhr", "Di - Fr 11.30 - 14.30", "Service midi 12h - 14h"],
      ...["Mittags", "Mittags:", "Am Mittag", "Le midi", "’s Middags", "Lunchtime", "At lunch"],
      ...["Mittagstisch (Montag Ruhetag)", "Lunch menu (closed Mondays)"],
      ...["Mittagskarte (an Feiertagen geschlossen)", "Menu du midi (fermé jours fériés)"],
      ...["Mittagstisch (Küche ab 14 Uhr geschlossen)", "Lunchkaart (gesloten op feestdagen)"],
      ...["Mittagskarte an Feiertagen geschlossen", "Mittagstisch, montags geschlossen"],
      ...["Mittagskarte – abends geschlossen", "Menu du midi, fermé le soir"],
      ...[
        "Mittagstisch ab 11.30, samstags geschlossen",
        "Mittagstisch bei Veranstaltungen geschlossen",
      ],
      ...["Mittagstisch - an den Wochenenden geschlossen", "Lunch menu, evenings closed"],
      ...["Mittagstisch, 24.12. bis 6.1. geschlossen", "Lunchkaart, 's avonds gesloten"],
    ];
    const evening = [
      ...["Abends", "Abends 17:30 - 22:00 Uhr.", "Abends Di - Sa 17:30 - 22:00 Uhr", "Dinner"],
      ...["Abends à la carte", "Di - Sa abends 17:30 - 22:00 Uhr", "In the evening", "Le soir"],
      ...["Abendkarte", "Unsere Abendkarte ab 17:30 Uhr", "Abendessen", "Dinner 17:30 - 22:00"],
      ...["Dinnermenü", "Soir : 19h00 - 22h00", "Abendspeisekarte", "Dinergerechten"],
      ...["Speisen am Abend", "Unsere wechselnden Abendgerichte", "Suggestions du soir"],
      ...["Abend", "Avond:", "Menu dîner", "La carte du soir", "Speisekarte (abends)"],
      ...["Abend ab 17:30 Uhr", "Abend Di - Sa", "Avond van 17:30 tot 22:00", "Speisekarte Abend"],
    ];
    const print = [
      (name: string, price: string) => `${name} ${price} €`,
      (name: string, price: string) => `${name} € ${price.replace(",", ".")}`,
      (name: string, price: string) => `${name}\n€ ${price}`,
      (name: string, price: string, i: number) => `${i + 19} - ${name} ${price} €`,
    ];
    const tabs = ["", "Speisekarte\nMittagskarte\nAbendkarte\nKontakt\n"];
    const open = "Öffnungszeiten\nDi - So 11:30 - 14:00 Uhr\nund 17:30 - 22:00 Uhr\n";
    for (const above of noon)
      for (const below of evening)
        for (const [i, line] of print.entries())
          for (const many of [1, 3]) {
            const lunch = [
              ...["Linsen", "Gulasch", "Käsespätzle"].map((d, k) => line(d, `${8 + k * 6},50`, k)),
            ].slice(0, many);
            const dinner = ["Rostbraten", "Zanderfilet", "Lammhaxe", "Rumpsteak"].map((d, k) =>
              line(d, `${17 + k * 2},20`, k + 3),
            );
            const top = i % 2 ? tabs[many % 2] : many === 1 ? open : "";
            const text = [`${top}Gasthof`, above, ...lunch, below, ...dinner].join("\n");
            const url = "https://gasthof.example/speisekarte";
            const courses = extractMenu(doc(text, { url })).map((d) => d.course);
            expect(courses, text).toEqual([
              ...lunch.map(() => "lunch"),
              ...dinner.map(() => "dinner"),
            ]);
          }
  }, 60_000);

  it("gives a price to the dish it is printed for", () => {
    const read = (text: string) =>
      extractMenu(doc(text, { url: "https://gasthof.example/speisekarte" })).map(
        (d) => `${d.name} ${d.price}`,
      );
    // (what is in a dish stands below its price)
    const behind = [
      ...["Karte", "17 - Crunchy Squid", "€7,90", "Frittierter Tintenfisch mit Chili-Dip"],
      ...["18 - CRISPY PRAWN", "€8,50", "Garnelen paniert mit Reisflocken", "19 - Kimchi"],
      ...["€5,50", "Pikant eingelegter Kohl", "20 - Yakitori", "€6,50", "Huhn mit Teriyaki"],
    ].join("\n");
    expect(read(behind)).toEqual([
      ...["17 - Crunchy Squid 7.9", "18 - CRISPY PRAWN 8.5", "19 - Kimchi 5.5"],
      "20 - Yakitori 6.5",
    ]);
    const plain = [
      ...["Karte", "Linsen", "9,50 €", "Mit Butter | Ingwer | Reis", "Seelachs", "10,50 €"],
      ...["In Currysoße, mit Reis, scharf", "Fladenbrot", "2,50 €", "Mit Knoblauch", "Huhn Masala"],
      ...["11,50 €", "Mit Reis", "Lammspieß", "14,50 €"],
    ].join("\n");
    expect(read(plain)).toEqual([
      ...["Linsen 9.5", "Seelachs 10.5", "Fladenbrot 2.5", "Huhn Masala 11.5", "Lammspieß 14.5"],
    ]);
    // (or above it)
    const front = [
      ...["Karte", "Pizza Salami", "mit Oregano", "8,50 €", "Pizza Funghi", "mit Pilzen"],
      ...["9,50 €", "Garnelen", "in Knoblauch", "12,90 €", "Lammspieß", "mit Reis", "14,50 €"],
    ].join("\n");
    expect(read(front)).toEqual([
      ...["Pizza Salami 8.5", "Pizza Funghi 9.5", "Garnelen 12.9", "Lammspieß 14.5"],
    ]);
    // (nobody can say whose price that is)
    const either = `Karte\nGarnelencurry\n19,90 €\nRiesengarnelen in Kokosmilch\nMangosaft\n3,50 €\nTee 2,50 €\nWasser 2,50 €\nKaffee 2,50 €`;
    expect(read(either).join()).not.toMatch(/Riesengarnelen/);
    // (one above the other, and only the lower one looks like a description)
    const two = `Karte\nKnusper-Garnelen\nv Knoblauchbrot\n5,45 €\nTee 2,50 €\nWasser 2,50 €\nKaffee 2,50 €\nSaft 2,50 €`;
    expect(read(two).join()).not.toMatch(/Garnelen/);
    // (a column of names beside one of prices)
    const columns = `Karte\nZwiebelrostbraten\nPenne Napoli\nPenne Pesto\n29,90 €\n8,90 €\n9,90 €\nTee 2,50 €\nWasser 2,50 €\nKaffee 2,50 €\nSaft 2,50 €`;
    expect(read(columns).join()).not.toMatch(/Penne|braten/);
    // (how big it is, below the name)
    for (const size of ["30 cm", "ca. 250 g", "250g"]) {
      const sizes = ["Salami", "Funghi", "Tonno", "Napoli"].map(
        (n, i) => `Pizza ${n}\n${size}\n${8 + i},90 €`,
      );
      expect(read(`Karte\n${sizes.join("\n")}`), size).toEqual([
        ...["Pizza Salami 8.9", "Pizza Funghi 9.9", "Pizza Tonno 10.9", "Pizza Napoli 11.9"],
      ]);
    }
    // ("Produktinfo" beside every dish is none)
    const label = [1, 2, 3, 4, 5, 6, 7].map(
      (i) => `mit Käse\nPizza ${"ABCDEFG"[i]}ona\nProduktinfo\n${i + 7},50 €`,
    );
    expect(read(`Karte\n${label.join("\n")}`).join()).not.toMatch(/Produktinfo|Käse/);
  });

  it("never gives a dish another one's price, however a menu is printed", () => {
    const names =
      "Pizza Salami|Zwiebelrostbraten|Garnelencurry|Lammhaxe|Käsespätzle|Gulasch|Butter Chicken|Tofu Wok|Lasagne|Penne Arrabbiata|Risotto|Rumpsteak|Forelle|Maultaschen|Cheeseburger|Gyros|Bun Cha|Knoblauchbrot|Wurstsalat|Currywurst".split(
        "|",
      );
    const inside = [
      ...["mit Reis und Salat", "Tomaten, Käse, Basilikum", "Frische Pilze in Rahm", "(scharf)"],
      ...["Garnelen in Kokosmilch", "Zwiebeln | Gurke | Rind", "Klassisch und wohltuend", ""],
      "Zartes Fleisch aus dem Ofen, langsam gegart und mit Kräutern verfeinert",
    ];
    const letters = (s: string) => s.toLowerCase().replace(/\P{L}/gu, "");
    let seed = 7;
    const below = (n: number) => {
      // (mulberry32: a simpler one soon writes the same menus again)
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n);
    };
    const right = { own: 0, front: 0, behind: 0, column: 0, sides: 0, codes: 0 };
    const sides = [
      "Pommes und Salat",
      "Kartoffelsalat",
      "Käsespätzle und Salat",
      "Reis und Gemüse",
    ];
    for (let menu = 0; menu < 600; menu++) {
      const how =
        (["own", "front", "behind", "column", "sides", "codes"] as const)[menu % 6] ?? "own";
      const [number, code] = [["", "", "#", ". ", " - "][below(5)] ?? "", ["", " a,c,g"][below(2)]];
      const dishes = names.slice(below(8)).map((name, i) => ({
        name: `${number === "#" ? `#${i + 1} ` : number ? `${i + 1}${number}` : ""}${name}${code}`,
        text:
          how === "sides" ? (i % 2 && sides[below(4)]) || "" : (inside[below(inside.length)] ?? ""),
        price: 5.9 + i,
      }));
      const cost = (price: number) => `${price.toFixed(2).replace(".", ",")} €`;
      const lines = dishes.flatMap(({ name, text, price }) => {
        const all = how === "own" ? [`${name} ${cost(price)}`, text] : [name, text, cost(price)];
        if (how === "codes") all.push(`(${["A,C", "A,C,G,L", "G", "A,C,M"][below(4)]})`);
        return (how === "behind" ? [name, cost(price), text] : all).filter(Boolean);
      });
      const block = [...dishes.map((d) => d.name), ...dishes.map((d) => cost(d.price))];
      const text = ["Gasthof", "Karte", ...(how === "column" ? block : lines)].join("\n");
      for (const got of extractMenu(doc(text))) {
        const is = dishes.find((d) => Math.abs(d.price - got.price) < 0.01);
        const [name, own] = [letters(got.name), letters(`${is?.name} ${is?.text}`)];
        const other = dishes.find(
          (d) => d !== is && [d.name, d.text].some((s) => s && letters(s).includes(name)),
        );
        expect(own.includes(name) || !other, `${got.name} ${got.price}\n${text}`).toBe(true);
        if (letters(is?.name ?? "").includes(name)) right[how]++;
      }
    }
    // (and most of them are read)
    expect(right.own).toBeGreaterThan(1000);
    expect(right.behind).toBeGreaterThan(900);
    expect(right.front).toBeGreaterThan(700);
    expect(right.sides).toBeGreaterThan(700);
    expect(right.codes).toBeGreaterThan(700);
  }, 60_000);

  it("reads sides below a dish, codes on lines of their own and a heading above", () => {
    const read = (lines: string[]) =>
      extractMenu(doc(["Karte", ...lines].join("\n"))).map((d) => `${d.name} ${d.price}`);
    const soups = ["Flädlesuppe", "5,50 €", "Tomatensuppe", "5,90 €", "Kürbissuppe", "6,50 €"];
    const mains = [
      ...["Wiener Schnitzel", "Pommes und Salat", "19,90 €", "Cordon bleu", "Kartoffelsalat"],
      ...["18,90 €", "Hähnchenbrust", "Käsespätzle und Salat", "18,50 €"],
    ];
    expect(read([...soups, ...mains]).slice(3)).toEqual([
      ...["Wiener Schnitzel 19.9", "Cordon bleu 18.9", "Hähnchenbrust 18.5"],
    ]);
    // (but below "Beilagen" the sides are what is sold)
    const only = ["Beilagen", "Pommes frites", "4,00 €", "Salate", "Gemischter Salat", "4,50 €"];
    expect(read([...soups, ...only]).slice(-2)).toEqual([
      ...["Pommes frites 4", "Gemischter Salat 4.5"],
    ]);
    const names = ["Wiener Schnitzel", "Zwiebelrostbraten", "Käsespätzle", "Gulasch", "Linsen"];
    const codes = ["(A,C)", "(A,C,G,L)", "(A,G)", "(A,C,M)", "(G)"];
    for (const order of [0, 1, 2])
      expect(
        read(
          names.flatMap((name, i) => {
            const [price, code] = [`${14 + i},90 €`, codes[i] as string];
            if (!order) return [name, price, code];
            const text = "mit Pommes und Salat";
            return order === 1 ? [name, text, code, price] : [name, price, text, code];
          }),
        ),
        `${order}`,
      ).toEqual(names.map((name, i) => `${name} ${14 + i}.9`));
    const parts = ["Schwein", "Sahnelendchen", "mit Spätzle", "24,90 €", "Rind"].concat(
      ...["Zwiebelrostbraten", "mit Spätzle", "28,90 €", "Pfeffersteak", "mit Rösti", "29,90 €"],
      ...["Weitere anzeigen", "Tafelspitz", "mit Meerrettich", "21,90 €"],
    );
    expect(read(parts)).toEqual([
      ...["Sahnelendchen 24.9", "Zwiebelrostbraten 28.9", "Pfeffersteak 29.9", "Tafelspitz 21.9"],
    ]);
  });

  it("takes a small menu for everybody's, and nothing above a shared plate for a price", () => {
    const four = "Gulasch 9,90 €\nSchnitzel 11,90 €\nLinsen 8,90 €\nMaultaschen 9,50 €";
    const read = (text: string) => extractMenu(doc(`Karte\n${text}`)).map((d) => d.course);
    for (const heading of [
      ...["Unsere kleine Mittagskarte", "Unsere kleine Vesperkarte", "Unsere kleinen Klassiker"],
      ...["Für die kleine Auszeit", "Onze kleine lunchkaart", "Für den kleinen Hunger"],
    ])
      expect(read(`${heading}\n${four}`), heading).not.toContain("kids");
    const mains = "Hauptgerichte\nRostbraten 24,90 €\nZander 21,90 €";
    const kids = `${mains}\nKinderkarte\nNudeln 5,90 €\nPommes 3,90 €\nRäuberteller 0,00 €`;
    expect(read(kids)).toEqual(["main", "main", "kids", "kids"]);
    // (without a heading nobody knows whose they are)
    expect(read(`${mains}\n${four}\nRäuberteller 0,00 €`)).toEqual([
      ...["main", "main", "special", "special", "special", "special"],
    ]);
  });

  it("knows a part for children by its heading", () => {
    for (const heading of [
      ...["Für unsere Kleinen", "Für unsere kleinen\nGäste", "Für die Kleinen!", "Kleine Gäste"],
      ...["Für kleine Gäste", "For the little ones", "Menu enfant", "Pour les petits"],
      ...["Voor de kleintjes", "Kinderkarte", "Für unsere kleinen Freunde", "Für die Jüngsten"],
      ...["Für kleine Piraten", "Menu bimbi", "Petits gourmets", "Voor de kleine eters"],
    ]) {
      const text = `Karte\nHauptgerichte\nRostbraten 24,90 €\nZander 21,90 €\n${heading}\nSchnitzel mit Pommes 8,90 €\nSpaghetti 6,90 €`;
      const courses = extractMenu(doc(text)).map((d) => d.course);
      expect(courses, heading).toEqual(["main", "main", "kids", "kids"]);
    }
    for (const heading of ["Für den kleinen Hunger", "Petits déjeuners", "Kleine Gerichte"]) {
      const text = `Karte\n${heading}\nToast 8,90 €\nRührei 6,90 €\nLinsen 6,90 €\nOmelett 6,90 €`;
      expect(
        extractMenu(doc(text)).map((d) => d.course),
        heading,
      ).not.toContain("kids");
    }
  });

  it("knows a meal by its name, and by nothing else", () => {
    const meal = (name: string) => isMeal({ name } as Dish);
    for (const name of [
      ...[
        "Pizza Funghi",
        "Schnitzel mit Pommes",
        "Hähnchen-Curry",
        "25 - Red Curry",
        "Steak frites",
      ],
      ...["Käsespätzle", "Penne10,12 Amatriciana (Tomatensauce17)", "Gemüse-Maultaschen", "Döner"],
      ...["Chili con Carne", "Fish and Chips", "Fish & Chips", "Spareribs"],
      ...["Rinderroulade", "Zanderfilet | Salbeibutter", "Flammkuchen", "Rigatoni ai 4 Formaggi"],
    ])
      expect(meal(name), name).toBe(true);
    for (const name of [
      ...["Pizzabrötchen", "Beef consommé with Maultaschen", "Pizza Pane (Pizzabrot mit Öl)"],
      ...["Wodka, Holunder, Mango, Ananas & Zitrone", "vegetarisch", "#10 Krabben Cocktail"],
      ...["Salsa Norcina Trüffelsoße mit scharfer Salami", "Ponzu-Sauce", "Obstsalat", "Pizzabrot"],
      ...[
        "Tomatensalat mit Thunfisch",
        "Stellplatz/Garage",
        "Maultaschensuppe",
        "Spätzle mit Soße",
      ],
      ...[
        "L’ultimo menù prima della pausa",
        "Süßkartoffel-Fritten",
        "Apfelkuchen",
        "Tafelwasser 1 l",
      ],
    ])
      expect(meal(name), name).toBe(false);
  });

  it("takes no season for a week, and no dish below the extras for one", () => {
    const text =
      "Speisekarte\nHauptgerichte\nRostbraten 24,50 €\nExtras: Kräuterbutter 1,50 €, Pfeffersoße 2,00 €\nKässpätzle 9,90 €\nMaultaschen 9,50 €\nLinsen 9,80 €";
    const read = (t: string) => extractMenu(doc(t, { url: "https://gasthof.example/speisekarte" }));
    expect(read(text).map((d) => d.price)).toEqual([24.5, 9.9, 9.5, 9.8]);
    for (const line of [
      "Winterspeisekarte vom 1.11. bis 28.2.",
      "Speisekarte - Betriebsferien vom 24.12. bis 6.1.",
      "Extra große Portion: Schnitzel 19,90 €",
    ])
      expect(
        read(`${line}\nKässpätzle 9,90 €\nMaultaschen 9,50 €\nLinsen 9,80 €\nGulasch 12,50 €`)
          .slice(-4)
          .map((d) => d.course),
        line,
      ).toEqual(Array(4).fill("other"));
    expect(
      read("Wochenkarte vom 28.12. bis 3.1.\nLinsen 9,80 €\nCurry 9 €\nReis 8 €\nSuppe 6 €")[0],
    ).toMatchObject({ course: "special" });
  });

  it("takes no extra for a dish", () => {
    const text =
      "Speisekarte\nHauptgerichte\nKässpätzle 13,50 €\nGulasch 14,50 €\nCurry 12,50 €\nEXTRAS mit Aufpreis: Rahmsoße 2,00 €,\nPilzrahmsoße 2,50 €, Kässpätzle 3,00 €\nDesserts\nEis 4,50 €";
    const dishes = extractMenu(doc(text, { url: "https://gasthof.example/speisekarte" }));
    expect(dishes.map((d) => d.price)).toEqual([13.5, 14.5, 12.5, 4.5]);
  });

  it("takes a litre of beer for a drink", () => {
    const lines =
      "Speisekarte\nHauptgerichte\nKäsespätzle 12,90 €\nMaß 10,00 €\nSchnitzel 15,90 €\nRostbraten 24,50 €";
    const dishes = extractMenu(doc(lines, { url: "https://gasthof.example/speisekarte" }));
    expect(dishes.map((d) => [d.name, d.course])).toEqual([
      ["Käsespätzle", "main"],
      ["Maß", "drink"],
      ["Schnitzel", "main"],
      ["Rostbraten", "main"],
    ]);
  });

  it("finds dishes, prices and courses, not vouchers", () => {
    const dishes = extractMenu(menu);
    expect(dishes.map((d) => [d.name, d.price, d.course])).toEqual([
      ["Flädlesuppe", 4.9, "starter"],
      ["Käsespätzle", 12.9, "main"],
      ["Zwiebelrostbraten", 24.5, "main"],
      ["Vegane Maultaschen", 13.5, "main"],
      ["Schnitzel mit Pommes", 15.9, "main"],
      ["Apfelschorle 0,5 l", 4.2, "drink"],
      ["Cappuccino", 3.4, "coffee"],
    ]);
    expect(dishes.filter((d) => d.vegan).map((d) => d.name)).toEqual(["Vegane Maultaschen"]);
    expect(mains(dishes)).toHaveLength(4);
  });

  it("takes no surcharge for a dish's price", () => {
    const lines = ["Pizza Margherita 9,50 €", "Burger 12,00 €", "Salat 8,00 €", "Suppe 5,00 €"];
    const added = [
      ...[
        "glutenfreie Pizza Aufpreis 3€",
        "Beilage zum Burger zzgl. 2,00 €",
        "Burger price + €4.90",
      ],
      ...["Zu den Steaks gibt es auch Pommes (+ 2,50 €)", "Käse gegen einen Aufpreis von 2,00 €"],
      ...["Pizza sans gluten supplément 2,00 €"],
      ...["vegane Pizza zuzügl. 2,00 €", "Pizza glutenfrei plus 3,00 €", "mit Käse 1,50 € mehr"],
    ];
    const dishes = extractMenu(doc(["Speisekarte", ...lines, ...added].join("\n")));
    expect(dishes.map((d) => d.price)).toEqual([9.5, 12, 8, 5]);
  });

  it("takes a room's name for no cosy place, and a question back for no children's menu", () => {
    const traits = (text: string) =>
      extractTraits(doc(text)).map((f) => (f.type === "trait" ? f.trait : ""));
    for (const name of ["Cosy One", "Cosy Einzelzimmer", "Cosy Double Room"])
      expect(traits(`${name} mit Bad`), name).not.toContain("cozy");
    for (const name of ["Cosy Comfort Zimmer", "Cosy Standard Doppelzimmer", "Cosy Family Room"])
      expect(traits(`${name} mit Bad`), name).not.toContain("cozy");
    expect(traits("Cosy Twin")).not.toContain("cozy");
    expect(traits("Our cosy pub has a fireplace.")).toContain("cozy");
    for (const text of [
      "Cosy single malt bar",
      "Unser cosy Restaurant, Zimmer ab 80 €",
      "A cosy pub, twin rooms upstairs",
      "Cosy Nebenzimmer für Feiern",
    ])
      expect(traits(text), text).toContain("cozy");
    expect(traits("Hier geht es zur Kinderkarte, Reservierung auf Anfrage")).toContain("kidsMenu");
    expect(traits("Fragen zur Kinderkarte beantworten wir gern.")).not.toContain("kidsMenu");
    expect(
      traits("Bei Fragen, etwa zu Kinderportionen, lohnt sich eine kurze Rückfrage."),
    ).not.toContain("kidsMenu");
    for (const text of ["Wir haben Kinderportionen.", "Kinderteller auf Anfrage"])
      expect(traits(text), text).toContain("kidsMenu");
    expect(traits("Fragen Sie nach unserer Kinderkarte!")).toContain("kidsMenu");
    for (const text of ["A cosy double-fronted pub", "Our cosy rooms and restaurant"])
      expect(traits(text), text).toContain("cozy");
  });

  it("takes what is on top for no dish, whatever stands behind it", () => {
    const lines = ["Pizza Margherita 9,50 €", "Burger 12,00 €", "Salat 8,00 €", "Suppe 5,00 €"];
    const added = [
      ...["3 Medaillons auf Wunsch 8,00€ Aufpreis 2, a, c, l , 4", "Käse Plus 1,50 €"],
      ...["Glutenfreier Teig 2,50 € Aufpreis pro Pizza", "Steak Plus 5,50 €"],
      ...["Rinderfilet statt Schwein 6,50 € Aufpreis zum Gericht"],
      ...["Supplément frites 6,00 € en plus du plat", "Glutenvrije bodem 2,00 € toeslag per pizza"],
      ...["Glutenfreier Boden 2,50 € Aufpreis pro Pizza, Käse 1,50 € Aufpreis"],
    ];
    const read = (more: string[]) =>
      extractMenu(doc(["Speisekarte", ...lines, ...more].join("\n"))).map((d) => d.price);
    for (const line of added) expect(read([line]), line).toEqual([9.5, 12, 8, 5]);
    expect(read(["Calzone 9,00 € | groß 3,00 € Aufpreis | Gulasch 11,00 €"])).toEqual([
      ...[9.5, 12, 8, 5],
      ...[9, 11],
    ]);
    expect(read(["Calzone glutenfrei 11,00 € Aufpreis 2,00 €"])).toContain(11);
    expect(read(["Lunch Plus 12,50 €", "Bowl Plus 11,50 €"])).toEqual([
      ...[9.5, 12, 8, 5],
      ...[12.5, 11.5],
    ]);
    expect(read(["Pizza Tonno 9,60 € Zuschlag glutenfrei 2,00 €"])).toEqual([9.5, 12, 8, 5, 9.6]);
    // (that is the cheese's)
    expect(read(["Döner 6,50 € Aufpreis Käse 1,00 €"])).toContain(6.5);
  });

  it("keeps the dish in front of a 'more', and takes no price that isn't its own", () => {
    const lines = [
      ...["Schnitzel 12,90 € Mehr erfahren", "Burger 9,90 € mehr Infos"],
      ...["Pizza Margherita 8,50 € extra Käse 1,50 €", "Döner 6,50 € extra scharf"],
      ...["Frühstück Plus 12,50 €", "Suppe 5,00 €"],
      // that much less, and a second price behind the first
      ...["Ohne Beilagen erhältst Du 2,90", "MATCHA LATTE 5.90 · 1.00"],
    ];
    const dishes = extractMenu(doc(["Speisekarte", "Alle Preise in €", ...lines].join("\n")));
    expect(dishes.map((d) => [d.name, d.price])).toEqual([
      ["Schnitzel", 12.9],
      ["Burger", 9.9],
      ["Pizza Margherita", 8.5],
      ["Döner", 6.5],
      ["Frühstück Plus", 12.5],
      ["Suppe", 5],
      ["MATCHA LATTE", 5.9],
    ]);
  });

  it("calls a dish vegan only for its own words, and shows them", () => {
    const menu = extractMenu(
      doc(
        "Speisekarte\nVegane & vegetarische Küche\nChicken Korma 12,90 €\nPulpo vom Grill 30,90 €\nVegane Currywurst 9,90 €\nBuddha Bowl 12,50 €\nmit Quinoa, Avocado und veganer Mayo\nReisbowl 11,50 €\nmit Tofu, vegan\nVegan\nCaesar Salad 11,50 €\nmit Hähnchen, auch vegan\nKäsespätzle vegetarisch oder vegan 13,90 €\nBurger mit veganem Käse und Rindfleisch 14,90 €",
      ),
    );
    const vegan = menu.filter((d) => d.vegan);
    expect(vegan.map((d) => d.name)).toEqual(["Vegane Currywurst", "Reisbowl"]);
    for (const d of vegan) expect(d.quote).toMatch(/vegan/i);
  });

  it("takes no opening hours, days or allergens for prices", () => {
    const dishes = [
      "Fish and chips",
      "Schnitzel",
      "Curry",
      "Burger",
      "Risotto",
      "Lasagne",
      "Salat",
    ];
    const others = [
      ...["Monday to Friday 12.00 - 2.30pm", "Mittagsmenü 11.30 - 14.00 Uhr", "Sonntag: von 11.30"],
      ...["bis 21.00 Uhr", "Samstag\n12.00", "Montag-Samstag 7.00 - 10.30", "Check-in ab 15.00"],
      ...[
        "Küche 11.30 Uhr",
        "Das Lokal ist am 24.12. zu",
        "Fr 25.12",
        "Termin 05.12",
        "Täglich ab 18.00",
      ],
      ...["Tagliatelle 10,12", "Cola 1,11", "Do-So 10.00"],
      ...[
        "Weinabend 15.10.",
        "Live-Musik 30.10.",
        "Konzert 19.30",
        "Mittagstisch 11,30 - 14,00 Uhr",
      ],
    ];
    // with a sign on each price, and on none but one
    for (const [sign, more] of [
      ["€ ", ""],
      ["£", ""],
      ["CHF ", ""],
      ["", "\nAlle Preise in €"],
    ])
      for (const other of others) {
        const lines = dishes.flatMap((name, i) => [
          `${name} ${sign}${15 + i}.50`,
          `${name} mit Brot ${sign}${16 + i}.50`,
        ]);
        const read = extractMenu(
          doc([other, ...lines, other].join("\n") + more, { url: "https://pub.example/menu" }),
        );
        expect(read.map((d) => d.price).sort(), `${sign}: ${other}`).toEqual(
          dishes.flatMap((_, i) => [15.5 + i, 16.5 + i]).sort(),
        );
      }
    // but "ab" and "von … bis" stand in front of prices as well
    const from = dishes.map((name, i) => `${name} ab ${8 + i}.90 €`).join("\n");
    expect(extractMenu(doc(from))).toHaveLength(7);
  });

  it("takes no allergens, sizes or children's portions for prices", () => {
    const menu = extractMenu(
      doc(
        "Speisekarte\nHauptgerichte\nHamburger 3, 11 14,50 €\nRostbraten 24,90 €\nMaultaschen 12,90 €\nSchinken 3,16 6,50 €\nKinder Käsespätzle 7,50 €\nGetränke\nCola 0,33 3,20 €",
      ),
    );
    expect(menu.map((d) => d.price)).toEqual([14.5, 24.9, 12.9, 6.5, 7.5, 3.2]);
    expect(menu[4]?.course).toBe("kids");
  });

  it("takes nothing that goes into a coffee for a coffee", () => {
    const menu = extractMenu(
      doc(
        "Speisekarte\nHeißgetränke\nHeiße Schokolade 3,90 €\nChai 3,60 €\nTasse Kaffee 2,90 €\nCappuccino 3,40 €\nMit Cappuccino 1,20 €\nverfeinern Sie Ihren Kaffee mit einem leckeren Flavor 1,20 €",
      ),
    );
    expect(menu.filter((d) => d.course === "coffee").map((d) => d.price)).toEqual([
      3.9, 3.6, 2.9, 3.4,
    ]);
  });

  it("doesn't take an old file's prices for today's", () => {
    const at = (path: string) => outdated(doc("", { url: `https://gasthof.example${path}` }));
    expect(at("/wp-content/uploads/2023/05/Speisekarte.pdf")).toBe(true);
    expect(at("/uploads/getraenkekarte-11-22.pdf")).toBe(true);
    expect(at("/karte_nov_2026.pdf")).toBe(false);
    expect(at("/wp-content/uploads/2026/03/karte.pdf")).toBe(false);
    expect(at("/speisekarte/")).toBe(false);
    expect(at("/seit-1895/karte.pdf")).toBe(false);
  });

  it("is no menu with a few prices in a text", () => {
    expect(extractMenu(doc("Unsere Kurse kosten 12,00 €.\nEintritt 5,00 €"))).toEqual([]);
    const tickets = "Feb\n18 €\nVVK 15,00 €\nErm. 12,00 €\nAbendkasse 20,00 €\nErmäßigt 9,00 €";
    expect(extractMenu(doc(tickets))).toEqual([]);
  });

  it("reads a page made to be slow in no time to speak of", () => {
    const nasty = doc(
      `${"(a,b ".repeat(20_000)}\n${"1,1 ".repeat(20_000)}\n${"Mo ".repeat(20_000)}`,
    );
    expect(withinMs(5000, () => extractMenu(nasty))).toBeDefined();
    expect(
      withinMs(50, () => {
        for (;;);
      }),
    ).toBeUndefined();
  }, 60_000);
});

describe("traits", () => {
  it("takes nothing that is gone, still to come, or for some only", () => {
    const things = ["Sonnenterrasse", "Kinderspielplatz", "Biergarten", "kostenloses WLAN"];
    for (const thing of things) {
      expect(Object.values(traits(`Unser ${thing}`)), thing).toContain(true);
      for (const text of [
        `Unser ehemaliger ${thing} ist jetzt ein Parkplatz`,
        `${thing} ist zurzeit geschlossen`,
        `${thing} ist in Planung`,
        `Bald haben wir auch ${thing}`,
        `Früher hatten wir ${thing}`,
        `${thing} nur für Hausgäste`,
        `${thing} (ausschließlich für unsere Hotelgäste)`,
        `${thing} only for hotel guests`,
        `Wir planen für 2027 einen ${thing}`,
        `Our ${thing} will open in spring 2027`,
        `${thing} ab Frühjahr 2027`,
        `Wir hatten bis 2024 einen ${thing}`,
        `Bis 2020 gab es ${thing}`,
      ])
        expect(Object.values(traits(text)), text).not.toContain(true);
    }
    expect(traits("Sind Hunde erlaubt?\nJa, gerne")).toEqual({ dogs: true });
    for (const answer of ["Ja, bald", "Ja, aber nur für Hausgäste", "Yes, for hotel guests only"])
      expect(traits(`Sind Hunde erlaubt?\n${answer}`), answer).toEqual({});
  });

  const traits = (text: string) =>
    Object.fromEntries(
      extractTraits(doc(text)).map((f) => [f.type === "trait" ? f.trait : "", f.value]),
    );

  it("needs the place to say it of itself", () => {
    expect(traits("Genießen Sie unsere große Sonnenterrasse.")).toEqual({ outdoorSeating: true });
    expect(traits("Hunde sind bei uns herzlich willkommen!")).toEqual({ dogs: true });
    expect(traits("Unser Restaurant ist komplett barrierefrei.")).toEqual({ wheelchair: true });
    // (some dishes are, "almost vegan" is none)
    expect(traits("Bei uns findest du teilweise vegane Speisen.")).toEqual({ vegan: true });
    expect(traits("Unsere Küche ist fast vegan.")).toEqual({});
    expect(traits("We serve fast vegan food.")).toEqual({ vegan: true });
    expect(traits("Alles ist vegan oder fast vegan.")).toEqual({ vegan: true });
    // (once a year is no breakfast place)
    expect(traits("Weißwurstfrühstück am Heiligmorgen")).toEqual({});
    expect(traits("Osterbrunch für die ganze Familie")).toEqual({});
    expect(traits("Easter brunch on Easter Sunday, closed on Good Friday")).toEqual({});
    expect(traits("Brunch am Muttertag, erst ab 10 Uhr")).toEqual({});
    expect(traits("Brunch at Easter only from 10 am")).toEqual({});
    expect(traits("Mother's Day brunch with live music")).not.toHaveProperty("brunch");
    expect(traits("Jeden Sonntag Brunch, Osterbrunch mit Anmeldung.")).toEqual({ brunch: true });
    for (const once of [
      "Osterfrühstück: Jedes Kind bekommt ein Ei",
      "Jedes Jahr laden wir zum Osterfrühstück ein",
      "Easter brunch with something for every taste",
      "Easter brunch, a surprise for every child",
      ...["Jeden Ostersonntag Brunch", "Brunch every Easter Sunday"],
      ...["Oster-Brunch im Saal", "Muttertags-Brunch", "Brunch zum Valentinstag"],
    ])
      expect(traits(once), once).toEqual({});
    for (const once of [
      ...["Easter Sunday brunch", "Muttertag: Brunch von 10 bis 14 Uhr", "Brunch an Pfingsten"],
      ...["Brunch am Pfingstsonntag", "Brunch op Moederdag", "Muttertag: Frühstücksbuffet 19,90 €"],
      ...["Neujahrsbrunch", "Geburtstagsbrunch"],
    ])
      expect(traits(once), once).toEqual({});
    expect(traits("Unser Sonntagsbrunch")).toEqual({ brunch: true });
    for (const once of ["Whitsun brunch", "Brunch on Whit Monday", "Tweede pinksterdag brunch"])
      expect(traits(once), once).toEqual({});
    // (what else the line says of other days makes no weekly one of it)
    for (const once of [
      ...["Ostersonntag: Brunch, auch vegetarisch", "Am Ostersonntag Brunch, Mo-Fr Mittagstisch"],
      ...["Easter Sunday: brunch with live music, also for kids", "Muttertag: Brunch außer Haus"],
      ...["Muttertag: Frühstück ab 8 Uhr, auch zum Mitnehmen", "Brunch an Ostern, immer schön"],
    ])
      expect(traits(once), once).not.toHaveProperty(/rühst/.test(once) ? "breakfast" : "brunch");
    expect(traits("Brunch, auch an Ostern")).toEqual({ brunch: true });
    for (const once of [
      ...["Eerste kerstdag: brunch van 11 tot 14 uur", "Brunch op 1e paasdag"],
      ...["Brunch Ostersonntag 10-14 Uhr", "Ostersonntag großes Brunchbuffet"],
      ...["Brunch: Ostersonntag, 10-14 Uhr", "Brunch, Easter Sunday", "Brunch spécial Pâques"],
      ...["Karfreitag Brunch", "Christmas Day brunch buffet", "Brunch le 1er janvier"],
      ...["Brunch am Sonntag, 5. April 2026, 10-14 Uhr", "25. Dezember: Brunch"],
      ...[
        "Brunch am 26.12. von 10 bis 14 Uhr",
        "Brunch 05.04.26, 10-14 Uhr",
        "Brunch am 1. Advent",
      ],
      ...["Brunch an Christi Himmelfahrt", "Brunch op Hemelvaartsdag", "Bank Holiday brunch"],
    ])
      expect(traits(once), once).toEqual({});
    for (const daily of [
      ...["Pfingstmontag: Ruhetag, sonst täglich Frühstück ab 8 Uhr"],
      ...["New Year: closed, breakfast daily from 8", "Frühstück seit 1. Mai"],
      ...["Kerst: gesloten, ontbijt elke dag van 8 tot 11"],
    ])
      expect(traits(daily), daily).toEqual({ breakfast: true });
    expect(traits("Brunch jeden Sonntag, Ostern: Brunch mit Lamm")).toEqual({ brunch: true });
    // (next door in the yard is still this house)
    expect(traits("Frühstück gibt es nebenan im Wintergarten")).toEqual({ breakfast: true });
    // ("to go" is two things in English)
    for (const go of [
      ...["A great place to go with friends.", "We are ready to go!", "Kaffee aus Togo"],
      ...["If you want to go for a walk, the river is close.", "The place to go after work"],
      ...["Light snacks to go with your beer"],
    ])
      expect(traits(go), go).toEqual({});
    for (const go of [
      ...["Coffee to go", "To go", "Alle Speisen auch to go", "Eat in or to go", "To-Go-Becher"],
      ...["Viele nehmen ihr Essen to go mit", "All dishes are available to go."],
      ...["Burgers to go", "Schnitzel to go", "Dine in, to go, delivery", "To go orders welcome"],
      ...["Eat in or take it to go"],
    ])
      expect(traits(go), go).toEqual({ takeaway: true });
    // (a time or a price is no date)
    for (const daily of [
      "Frühstück 8.30 - 11.30.",
      "Frühstück 24/7, 9.10 €",
      "Frühstück (Stand 1.1.2026)",
    ])
      expect(traits(daily), daily).toEqual({ breakfast: true });
    // (some of a chain's places are not this one)
    for (const some of [
      ...["Einige unserer Filialen bieten kostenloses WLAN", "Je nach Standort gibt es Frühstück"],
      ...["Many of our restaurants offer free wifi", "Ausgewählte Filialen bieten Frühstück an"],
      ...["In den meisten unserer Restaurants sind Hunde willkommen"],
    ])
      expect(traits(some), some).toEqual({});
    for (const some of [
      ...["In mehreren Filialen gibt es Frühstück", "Dogs are welcome at several locations"],
      ...["In einigen Restaurants bieten wir auch Frühstück an.", "Dogs are allowed in some pubs"],
      ...["Viele Restaurants bieten kostenloses WLAN.", "Some restaurants serve breakfast"],
      ...["Dogs welcome in some of our pubs", "Unser Schwesterhotel bietet kostenlose Parkplätze"],
      ...["Nebenan im Café Müller gibt es Frühstück", "Das Museum gegenüber ist barrierefrei"],
    ])
      expect(traits(some), some).toEqual({});
    for (const all of [
      ...["In allen unseren Restaurants gibt es kostenloses WLAN"],
      ...["Our hotel is close to many restaurants and offers free wifi."],
      ...["Kostenloses WLAN, viele Restaurants in Laufnähe"],
      ...["Kostenloses WLAN, im Hotel nebenan ein Bäcker"],
      ...["One of the most popular restaurants in Ulm with free wifi"],
    ])
      expect(traits(all), all).toEqual({ wifi: true });
    for (const daily of [
      ...["Breakfast daily 8-11, Christmas: closed", "Ontbijt elke dag, Kerst: gesloten"],
      ...["Petit-déjeuner tous les jours, Noël : fermé"],
    ])
      expect(traits(daily), daily).toEqual({ breakfast: true });
    expect(traits("Breakfast every weekday, Christmas breakfast on 25 December")).toEqual({
      breakfast: true,
    });
    expect(traits("Easter brunch, and brunch every Sunday")).toEqual({ brunch: true });
    expect(traits("Breakfast 7-10 am, closed on Christmas Day")).toEqual({ breakfast: true });
    expect(traits("Unser Frühstück gibt es am Neujahrstag erst ab 10 Uhr")).toEqual({
      breakfast: true,
    });
    expect(traits("Weißwurstfrühstück am Samstag")).toEqual({ breakfast: true });
    expect(traits("Unser Frühstück am Osterberg")).toEqual({ breakfast: true });
    expect(traits("Brunch jeden Sonntag und an Ostern")).toEqual({ brunch: true });
    expect(
      traits("Erklärung zur Barrierefreiheit: Diese Website ist komplett barrierefrei."),
    ).toEqual({});
  });

  it("hears a no, and lets it win", () => {
    expect(
      traits("Hunde sind willkommen.\nIm Restaurant sind Hunde leider nicht erlaubt."),
    ).toEqual({
      dogs: false,
    });
    expect(traits("Bitte beachten: keine Kartenzahlung möglich.")).toEqual({ cards: false });
  });

  it("takes no sentence with a no in it for a yes", () => {
    for (const s of [
      "Kreditkarten werden nicht akzeptiert.",
      "EC-Karte ist leider nicht möglich.",
      "Wir haben leider keinen barrierefreien Zugang.",
      "Es sind keine eigenen Parkplätze vorhanden.",
      "Leider haben wir keine Hochstühle.",
      "Hochstühle, eine Spielecke und Laptops zum Arbeiten gibt es nicht.",
      "Reservierung ist nicht möglich.",
      "Wir bieten keine vegetarischen Gerichte an.",
      "Only guide dogs welcome.",
      "Nur Blindenhunde sind erlaubt.",
      "We don't have high chairs.",
      "Wij hebben helaas geen kinderstoel.",
      "Nous n'avons pas de chaise haute.",
      "Rollstuhlgerecht: Nein",
      "Rollstuhlgerecht\nNein",
      "Wickeltisch\n✗",
      "Barrierefreier Zugang – leider nicht",
      "Wickeltisch: nicht vorhanden",
      "Hochstühle: keine",
      "Kartenzahlung möglich: nein",
      "Dogs allowed: no",
      "Rollstuhlgerecht: ✗",
      "Rollstuhlgerecht ✗",
      "WLAN kostenlos ❌",
      "Hunde erlaubt ✗ (Hygiene)",
      "Wickeltisch: -",
      "Hunde erlaubt ×",
      "🚫 Hunde erlaubt",
      "Hunde erlaubt × (Hygiene)",
      "Hunde erlaubt: ☐ ja ☒ nein",
      "Hunde erlaubt\n☐ ja ☒ nein",
      "Hunde erlaubt: [ ] ja [x] nein",
      "Hunde erlaubt\n✖️",
      "Hunde erlaubt\n⛔️",
      // the words matched are only the start of what the cross is about
      "Vegane Gerichte ❌",
      "Kreditkarten akzeptiert ❌",
      "Chiens acceptés ✗",
      "Barrierefreie Räume ❌",
      "Hunde erlaubt: ( ) ja (x) nein",
      "Hunde erlaubt: ○ ja ● nein",
      "Hunde erlaubt: [x] nein",
      "☐\nHunde erlaubt",
      "[ ]\nHunde erlaubt",
      "Hunde erlaubt\n○ ja\n● nein",
      "Hunde erlaubt: ◯ ja ◉ nein",
      "Hunde erlaubt: ◻ ja ◼ nein",
      "Hunde erlaubt: ja oder nein",
      "Vegane Gerichte 👎",
      "Hunde erlaubt\n👎🏻",
      "Vegetarisch: ○ ja ○ nein",
      "Vegetarisches Menü\nJa\nNein",
      "Vegetarisches Menü\nBitte wählen\nJa\nNein",
      "Vegane Gerichte\nJa, gerne\nNein, danke",
      "Vegan option (Y or N)",
      "Vegan: Y | N",
      "Vegane Gerichte: Ja / N",
      "Hunde erlaubt: N",
      "Hunde erlaubt: 0",
      "Hunde erlaubt: false",
      "Vegane Speisen 🙅",
      "Hunde erlaubt ⛝",
      "Hunde erlaubt: Ja – Nein",
      "Hunde erlaubt\n○\n●",
      "Hunde erlaubt\nN",
      "Hunde erlaubt\n0",
      "Hunde erlaubt\nfalse",
      "Hunde erlaubt: k.A.",
      "Hunde erlaubt: k.A",
      "Hunde erlaubt: N/A",
      "Dogs allowed: N/A",
      "Hunde erlaubt: N.",
      "Hunde erlaubt: n.a.",
      "Honden toegestaan: n.v.t.",
      "Hunde erlaubt: N, WLAN: J",
      "Hunde erlaubt: N (Hygiene)",
      "Chiens acceptés : n'est pas possible",
      "Hunde erlaubt: nö",
      "Hunde erlaubt: 0.",
      "Hunde erlaubt (N)",
      "Hunde erlaubt = N",
      "Hunde erlaubt\nN/A",
      "Hunde erlaubt\nn.a.",
      "Hunde erlaubt\n(N)",
      "Hunde erlaubt\nfalse.",
      "Dogs allowed\nNo, sorry",
      "Dogs allowed\nNo, sorry\nNon, désolé",
      "Hunde erlaubt\nNein, danke\nNee",
      "Hunde erlaubt\nJ\nN",
      "Chiens acceptés\nO\nN",
      "Hunde erlaubt ❎",
      "Chiens acceptés (O/N)",
      "Dogs allowed\nChiens acceptés\nNo\nNon",
      "Dogs allowed\nChiens acceptés\nNo",
      "Hunde erlaubt\nDogs allowed\nNein, leider\nNo, sorry",
      "Kostenloses WLAN\nFree WiFi\nNein\nNo",
      "Hunde erlaubt\nKostenloses WLAN\nN\nN",
      "Hunde erlaubt\nDogs allowed\n0\n0",
      "Hunde erlaubt\nDogs allowed\nn.a.\nn.a.",
      "Hunde erlaubt [N]",
      "Hunde erlaubt | N",
      "Hunde erlaubt N",
      "Dogs allowed: nope",
      "Hunde erlaubt | n.a.",
      "Dogs allowed = false",
      "Hunde erlaubt [N / N]",
      "Hunde erlaubt\nN, leider",
      "Hunde erlaubt\nKostenloses WLAN\nNo\nNicht erlaubt",
      "Dogs allowed\nFree WiFi\nNo\nUnfortunately not",
      "Hunde erlaubt\nKostenloses WLAN\nNein, leider nicht\nPas possible",
      "Hunde erlaubt\nKostenloses WLAN\nLivemusik\nWickeltisch\nNein\nNein\nNein\nNein",
      // whose yes it is nobody knows
      "Dogs allowed\nFree WiFi\nYes\nN/A",
      "Hunde erlaubt\nKostenloses WLAN\nJa\nn.a.",
      "Dogs allowed\nFree WiFi\nN/A\nYes",
      "Dogs allowed\nFree WiFi\n✓\nNo",
      "Dogs allowed\nFree WiFi\n✓\n✗",
      "Dogs allowed\nFree WiFi\nYes\nN / A",
      "Dogs allowed\nFree WiFi\nN / A\nYes",
      "Hunde erlaubt\nKostenloses WLAN\nN\nJ (kostenlos)",
      "Dogs allowed\nFree WiFi\nN\nY, sure",
      "Dogs allowed\nFree WiFi\nNo¹\nNo¹",
      "Hunde erlaubt\nKostenloses WLAN\nNein 1)\nNein 1)",
      "Dogs allowed: none",
      "Hunde erlaubt\nKostenloses WLAN\nJa\nN, leider",
      "Dogs allowed\nFree WiFi\nLive music\nYes\nYes\nN/A",
      "Dogs allowed\nFree WiFi\nNo\n✓ kostenlos",
      "Chiens acceptés: aucune",
      "Chiens acceptés | N/A",
      "Dogs allowed\n—",
      "Dogs allowed: never",
      "Hunde erlaubt\nnie",
      "Hunde erlaubt\nentfällt",
      "Hunde erlaubt\nn/v",
      "Hunde erlaubt | n.z.",
      "Vegane Gerichte\nJa ____________________________________(45)\nNein ____________________________________(45)",
    ])
      expect(Object.values(traits(s)), s).not.toContain(true);
    expect(traits("Ein Wickeltisch ist leider nicht vorhanden.")).toEqual({});
    // the no is about something else
    expect(traits("Wir haben keinen Parkplatz, aber Hochstühle.")).toEqual({ highchair: true });
    expect(traits("Nicht nur vegane Gäste sind willkommen.")).toEqual({ vegan: true });
    expect(traits("Kostet das kostenlose WLAN etwas?\nNein.")).toEqual({});
    // (ticked claims are no answers to what stands above)
    expect(traits("Hunde erlaubt\n✓ Terrasse\n✓ Kostenloses WLAN")).toMatchObject({ dogs: true });
    expect(traits("Täglich Mittagstisch –")).toEqual({ lunchMenu: true });
    expect(traits("Chiens acceptés : n'hésitez pas")).toEqual({ dogs: true });
    expect(traits("Hunde erlaubt; n. Vereinbarung")).toEqual({ dogs: true });
    for (const s of ["Chiens acceptés : n'oubliez pas la laisse", "Hunde erlaubt: n. Absprache"])
      expect(traits(s), s).toEqual({ dogs: true });
    expect(traits("Hunde erlaubt\n10")).toEqual({ dogs: true });
    expect(traits("Hunde erlaubt\nWLAN\nNo smoking\nNo reservations")).toMatchObject({
      dogs: true,
    });
    expect(traits("❌ Hunde erlaubt")).toEqual({});
    expect(traits("❌\nHunde erlaubt")).toEqual({});
    expect(traits("WLAN kostenlos\n❌\nHunde erlaubt\n✅")).toEqual({});
    expect(traits("❌\nHunde erlaubt\n✅\nKostenloses WLAN")).toEqual({ wifi: true });
    expect(traits("✅\nHunde erlaubt\n❌\nKostenloses WLAN\n✅")).toEqual({});
    expect(traits("Ausstattung: ❌ Hunde erlaubt ✅ kostenloses WLAN")).toEqual({ wifi: true });
    expect(traits("Ausstattung: ✅ Hunde erlaubt ❌ Barrierefreier Zugang")).toEqual({});
    expect(traits("✅ Hunde erlaubt ❌ Barrierefreier Zugang")).toEqual({ dogs: true });
    expect(traits("WLAN kostenlos ✓ Vegane Speisen ✗")).toEqual({ wifi: true });
    expect(traits("✗ Hunde erlaubt ✓ WLAN kostenlos")).toEqual({ wifi: true });
    expect(traits("Hunde erlaubt ✗ WLAN kostenlos ✓")).toEqual({ wifi: true });
  });

  it("tells a room, one day or another branch from the place", () => {
    for (const s of [
      "Wir haben auch barrierefreie Zimmer und Apartments.",
      "Gibt es rollstuhlgerechte Parkplätze?\nJa, zwei.",
      "Barrierefreie Toilette im Erdgeschoss",
      "An einigen Standorten gibt es Hochstühle.",
      "Mittwochs freier Eintritt",
      "4 rollstuhlgerechte Apartements im Wohnhaus",
      "1 rollstuhlgerechte 2er-WG in der Gartenstraße",
      "Jeden 1. Freitag im Monat freier Eintritt",
    ])
      expect(traits(s), s).not.toMatchObject({ wheelchair: true });
    expect(traits("Mittwochs freier Eintritt")).toEqual({});
    expect(traits("Heiligabend - Eintritt frei!")).toEqual({});
    expect(traits("Die Abholung von Ausweisdokumenten ist nur hier möglich.")).toEqual({});
    expect(traits("Die Cucina ist unsere Küche im neuen Nebenraum des Cafés.")).toEqual({});
    expect(traits("Unser Nebenraum ist für 30 Personen.")).toEqual({ groups: true });
    expect(traits("An einigen Standorten gibt es Hochstühle.")).toEqual({});
  });

  it("takes no exception for the rule, neither way", () => {
    for (const s of [
      "Keine Liefergebühr, keine Aufschläge",
      "Der Krautsalat ist nicht vegan.",
      "Videos sind derzeit noch nicht vollständig barrierefrei.",
      "Am Dienstag ist keine Reservierung notwendig.",
      "An Heiligabend gibt es keinen Mittagstisch.",
      "Bitte keine Hunde auf den Bänken.",
      "Kuchen und Getränke bringt ihr selbst mit.",
      "Freier Eintritt:",
      "Freier Eintritt für Mitglieder des Verbands",
      "Konzerte - Eintritt frei!",
      "Außerhalb gibt es kostenlose Park & Ride Parkplätze.",
      "Wir wünschen euren Familien ein schönes Weihnachtsfest.",
      "Wir laden zum Gebetsfrühstück ein.",
      "Vorbestellte Bücher kannst du an der Ausleihe abholen.",
      "Kein To-Go-Plastikbesteck",
      "Wir liefern Exzellenz mit Leidenschaft.",
    ])
      expect(traits(s), s).toEqual({});
    expect(traits("Zahlung nur bargeldlos möglich")).not.toHaveProperty("cards", false);
    expect(traits("Der Eintritt ist frei.")).toEqual({ free: true });
    expect(traits("Derzeit kein Lieferservice.")).toEqual({ delivery: false });
    expect(traits("Bei uns sind keine Reservierungen möglich.")).toEqual({ reservation: false });
  });

  it("reads a question with its answer", () => {
    expect(traits("Gibt es einen Wickeltisch?\nJa, im Untergeschoss.")).toEqual({
      changingTable: true,
    });
    expect(traits("Gibt es einen Wickeltisch?\nNein, leider nicht.")).toEqual({
      changingTable: false,
    });
    expect(traits("Gibt es einen Wickeltisch?\nBitte fragen Sie uns.")).toEqual({});
  });
});

describe("whose website is it", () => {
  const place: Place = {
    id: "n1",
    lon: 9.99,
    lat: 48.4,
    tags: {
      name: "Gasthof Hirsch",
      amenity: "restaurant",
      "addr:street": "Lange Straße",
      "addr:housenumber": "7",
      "addr:postcode": "89073",
      "addr:city": "Ulm",
      phone: "+49 731 1234567",
    },
  };

  it("needs the address or the phone on the site", () => {
    expect(signs(place, "Lange Str. 7, 89073 Ulm")).toMatchObject({ street: true, postcode: true });
    expect(signs(place, "Tel. (0731) 123 45 67")).toMatchObject({ phone: true });
    expect(trust(place, [doc("Hirsch, Lange Straße 7")])).toBe("own");
    expect(trust(place, [doc("Bestes Online Casino 2026, sofort spielen")])).toBe("no");
  });

  it("doesn't take a year for a postcode", () => {
    expect([...postcodes("89073 Ulm, 1012 AB Amsterdam, seit 2026 Januar, 12,50 Euro")]).toEqual([
      "89073",
      "1012AB",
    ]);
  });

  it("leaves another branch's page alone", () => {
    const other = doc("Hirsch Aschaffenburg, Hauptstraße 1, 63739 Aschaffenburg");
    expect(speaksOf(place, other, "own")).toBe(false);
    expect(speaksOf(place, doc("Unsere Karte"), "own")).toBe(true);
    expect(speaksOf(place, doc("Unsere Karte"), "chain")).toBe(false);
    expect(
      speaksOf(place, doc("Karte", { url: "https://hirsch.example/ulm/karte" }), "chain"),
    ).toBe(true);
  });

  it("takes no menu and no car park of a branch in another town", () => {
    const towns = new Set(townsIn("Marktplatz 1, 88400 Biberach, und 73230 Kirchheim"));
    expect([...towns]).toEqual(["biberach", "kirchheim"]);
    expect(wordsIn("Bei uns essen, hotel-biberach.example")).toEqual(["essen"]);
    const home = doc("Hirsch, Lange Straße 7, 89073 Ulm");
    const menu = [
      "Speisekarte",
      ..."Pizza Pasta Lasagne Salat".split(" ").map((d) => `${d} 9,50 €`),
    ];
    const read = (url: string, text: string, website = "https://ulm.hirsch.example/") => {
      const tags = { ...place.tags, website };
      const { facts, dishes } = readSite({ ...place, tags }, [home, doc(text, { url })], [], {
        towns,
      });
      return [facts.length, dishes.length];
    };
    const karte = menu.join("\n");
    expect(read("https://hirsch.example/karte-kirchheim.pdf", karte)).toEqual([0, 0]);
    expect(
      read("https://hirsch.example/karte-kirchheim.pdf", karte, "https://hirsch.example/"),
    ).toEqual([0, 0]);
    // (the same for all branches, or another one's: the page doesn't say)
    expect(read("https://hirsch.example/karte.pdf", karte)[1]).toBe(0);
    expect(read("https://hirsch.example/karte-ulm.pdf", karte)[1]).toBe(4);
    expect(read("https://hirsch.example/karte.pdf", karte, "https://hirsch.example/")[1]).toBe(4);
    const parking = "100 m vom Bahnhof Biberach: 109 Zimmer, hoteleigene Tiefgarage";
    expect(read("https://hirsch.example/", parking)[0]).toBe(0);
    expect(read("https://hirsch.example/", parking.replace(" Biberach", ""))[0]).toBe(1);
  });

  it("takes no menu of another outlet of the same house", () => {
    const menu = "Pizza Pasta Lasagne Salat".split(" ").map((d) => `${d} 9,50 €`);
    const dishes = (website: string, url: string) => {
      const [home, karte] = [
        doc("Panorama in Ulm"),
        doc(["Speisekarte", ...menu].join("\n"), { url }),
      ];
      const tags = { name: "Panorama", amenity: "restaurant", website };
      return readSite({ ...place, tags }, [home, karte], [], { city: "Ulm" }).dishes.length;
    };
    const house = "https://hirsch.example/hotels/hotel-ulm";
    expect(dishes(`${house}/restaurants`, `${house}/piano-bar`)).toBe(0);
    expect(dishes(`${house}/restaurants`, `${house}/restaurants/karte-bar.pdf`)).toBe(0);
    expect(dishes(`${house}/panorama`, `${house}/piano-bar`)).toBe(0);
    const all = ["ulm", "ulm/index.html", "ulm/home", "ulm/panorama"];
    for (const link of all)
      expect(dishes(`https://hirsch.example/${link}`, "https://hirsch.example/ulm/karte")).toBe(4);
  });

  it("takes the warm kitchen's end, and a day with a stray blank", () => {
    const table = "Öffnungszeiten\nDienstag bis Sonntag 11-23 Uhr\n";
    const said = "Warme Küche täglich 12-20:30 Uhr und die kalte Küche bis 21:30 Uhr";
    expect(hours(table + said).kitchen).toMatch(/12:00-20:30/);
    expect(hours(table + said).kitchen).not.toMatch(/21:30/);
    expect(hours("Öffnungszeiten\nDi . bis Do. 16:00 bis 24:00\nFr. 18-23 Uhr").hours).toBe(
      "Tu-Th 16:00-24:00; Fr 18:00-23:00",
    );
    const fare = "Öffnungszeiten\nRegionale Küche mit internationalen Einflüssen.\nMo-Sa 11-23 Uhr";
    expect(hours(fare).kitchen).toBeUndefined();
  });

  it("keeps hours of a shared site to the place whose page it is", () => {
    const table = "Öffnungszeiten\nMo-Fr 9-18 Uhr\nSa 9-14 Uhr";
    const second: Place = {
      ...place,
      id: "n2",
      tags: { ...place.tags, "addr:street": "Kurzer Weg", phone: "" },
    };
    const home = doc("Hirsch: Lange Straße 7, 89073 Ulm");
    const both = doc(`Lange Straße 7 und Kurzer Weg 7\n${table}`);
    const own = doc(`Lange Straße 7\n${table}`);
    const types = (docs: Doc[]) => readSite(place, docs, [second]).facts.map((f) => f.type);
    expect(types([home, both])).toEqual([]);
    expect(types([home, own])).toEqual(["hours"]);
  });

  it("isn't sure of any page's hours if one has an exception it can't place", () => {
    const read = (...texts: string[]) =>
      readSite(
        place,
        texts.map((t) => doc(`Lange Straße 7\n${t}`)),
      ).facts.map((f) => f.type);
    const table = "Öffnungszeiten\nMo-Fr 9-18 Uhr";
    expect(read(table)).toEqual(["hours"]);
    expect(read(table, `${table}\nMittwoch Nachmittag geschlossen`)).toEqual([]);
    expect(read("Täglich geöffnet von 10-22 Uhr", "Öffnungszeiten\nSonntag 12-20 Uhr")).toEqual([]);
  });

  it("takes no prices of another country's money for the place's", () => {
    const dishes = ["Pizza Salami", "Lasagne", "Käsespätzle", "Rostbraten", "Maultaschen"];
    const menu = (sign: string) =>
      doc(["Lange Straße 7", "Speisekarte", ...dishes.map((d) => `${d} 12,50 ${sign}`)].join("\n"));
    const at = (lon: number, lat: number, sign: string) =>
      readSite({ ...place, lon, lat }, [menu(sign)]).dishes.length;
    expect(at(9.99, 48.4, "€")).toBe(dishes.length);
    expect(at(9.17, 47.64, "€")).toBe(0);
    // Kreuzlingen and London in their own; what a crown buys the rules don't know
    expect(at(9.17, 47.64, "CHF")).toBe(dishes.length);
    expect(at(-0.12, 51.5, "")).toBe(0);
    expect(at(18.07, 59.33, "SEK")).toBe(0);
    expect(at(32.85, 39.93, "€")).toBe(0);
  });

  it("shows no quote where the page forbids it, or a person is named", () => {
    const home = "Lange Straße 7";
    const read = (text: string, more: Partial<Doc> = {}) =>
      readSite(place, [doc(`${home}\n${text}`, more)]).facts.map((f) => f.quote);
    expect(read("Hunde sind bei uns willkommen.")).toEqual(["Hunde sind bei uns willkommen."]);
    expect(read("Hunde sind bei uns willkommen.", { noSnippet: true })).toEqual([""]);
    expect(read("Inhaber Max Muster: Hunde sind bei uns willkommen.")).toEqual([""]);
    for (const who of ["Inhaber:", "Geschäftsführer:", "Küchenchef:", "Unser Koch", "Gastgeberin"])
      expect(read(`Hunde sind bei uns willkommen, ${who} Maria Muster`), who).toEqual([""]);
    expect(read("Hunde sind willkommen, sagt Sterneköchin Maria Muster.")).toEqual([""]);
    expect(read("Maria Muster, Inhaberin: Hunde sind bei uns willkommen.")).toEqual([""]);
    expect(namesPerson("Küchenmeister Max Muster")).toBe(true);
    expect(namesPerson("Jägermeister Red Bull")).toBe(false);
    expect(read("Hunde sind bei unserem Koch willkommen.")).not.toContain("");
    // nor in the proof of what is in a dish, which is cut when somebody asks for it
    const proof = (text: string, more: Partial<Doc> = {}) => {
      const menu = `${home}\nRostbraten\n${text}\n19,50 €\nSuppe 5,50 €\nSalat 6,50 €\nEis 4,50 €`;
      const { dishes } = readSite(place, [doc(menu, more)]);
      return quoteOf(dishes[0] as Dish, ["Spätzle"]);
    };
    expect(proof("mit Spätzle und Soße")).toContain("Spätzle");
    expect(proof("mit Spätzle und Soße", { noSnippet: true })).toBe("");
    expect(proof("mit Spätzle nach dem Rezept von Frau Muster")).not.toContain("Muster");
    const long = `mit Spätzle und ${"feinem Gemüse und ".repeat(12)}Soße`;
    expect(proof(long).length).toBeLessThanOrEqual(QUOTE_MAX + 4);
  });
});

it("cuts a quote around the words that count", () => {
  const long = `${"Wort ".repeat(60)}Hunde sind willkommen ${"Ende ".repeat(60)}`;
  const at = long.indexOf("Hunde");
  const q = quote(long, at, at + 21);
  expect(q).toContain("Hunde sind willkommen");
  expect(q.length).toBeLessThanOrEqual(QUOTE_MAX + 4);
});

describe("a page read by a language model", () => {
  const page = doc(
    "Vegane Gerichte\nCurry aus roten Linsen\nmit Reis\n11,90 €\nBowl 9.50\nFleischgerichte\nRostbraten 24 €\nHunde sind bei uns willkommen.\nDi – Fr 11.30 bis 14 Uhr und 17 bis 22 Uhr",
  );
  const read = (reading: Partial<PageReading>) =>
    verified(page, { dishes: [], traits: [], ...reading });

  it("keeps a dish that stands there with its price, and shows the page's words", () => {
    const { dishes } = read({
      dishes: [
        {
          name: "Curry aus roten Linsen",
          price: 11.9,
          course: "main",
          diet: "vegan",
          dietWords: "Vegane Gerichte",
        },
        { name: "rostbraten", price: 24, course: "main" },
      ],
    });
    expect(dishes.map((d) => [d.name, d.price, d.vegan, d.quote])).toEqual([
      ["Curry aus roten Linsen", 11.9, true, "Curry aus roten Linsen · Vegane Gerichte · 11,90 €"],
      ["Rostbraten", 24, false, "Rostbraten · 24 €"],
    ]);
  });

  it("drops what the model made up", () => {
    const { dishes, facts } = read({
      dishes: [
        { name: "Linsencurry", price: 11.9, course: "main" },
        { name: "Bowl", price: 8.5, course: "main" },
        { name: "Bowl", price: 9.5, course: "main", diet: "vegan", dietWords: "alles vegan" },
        { name: "Rostbraten", price: 24, course: "main", diet: "vegan", dietWords: "Rostbraten" },
      ],
      traits: [
        { id: "dogs", value: true, words: "Hunde sind bei uns willkommen." },
        { id: "wifi", value: true, words: "Kostenloses WLAN" },
      ],
      hours: {
        value: "Tu-Fr 11:30-14:00,17:00-23:00",
        words: "Di – Fr 11.30 bis 14 Uhr und 17 bis 22 Uhr",
      },
    });
    expect(dishes.map((d) => [d.name, d.price, d.vegan])).toEqual([
      ["Bowl", 9.5, false],
      ["Rostbraten", 24, false],
    ]);
    expect(facts.map((f) => f.type === "trait" && f.trait)).toEqual(["dogs"]);
  });

  it("takes hours whose every time stands there, in a form that can be read", () => {
    const words = "Di – Fr 11.30 bis 14 Uhr und 17 bis 22 Uhr";
    const value = "Tu-Fr 11:30-14:00,17:00-22:00";
    expect(read({ hours: { value, words } }).facts).toMatchObject([{ type: "hours", value }]);
    expect(read({ hours: { value: "whenever 11:30", words } }).facts).toEqual([]);
  });
});

describe("dishes a page names", () => {
  it("shows the sentence, and leaves out one that says no", () => {
    const pages = [
      doc("Bei uns gibt es keine Schnitzel.\nHausgemachte Maultaschen und Rostbraten"),
    ];
    const found = mentions(pages, new Set(["schnitzel", "maultaschen"]));
    expect([...found.keys()]).toEqual(["maultaschen"]);
    expect(found.get("maultaschen")?.quote).toBe("Hausgemachte Maultaschen und Rostbraten");
  });

  it("takes a citizen for no burger, and kitchens for no cake", () => {
    const menu = ["Burger", "Kuchen", "Gemüsesuppe"].map((name) => ({ name, text: name }) as Dish);
    const known = dishWords([menu, menu]);
    const found = (text: string) => [...mentions([doc(text)], known).keys()];
    expect(found("Für alle Bürger. Wir planen Küchen")).toEqual([]);
    expect(found("Burger und Kuchen, Gemüsesuppe")).toEqual(["burger", "kuchen", "gemusesuppe"]);
  });

  it("takes neither the allergens nor what other places cook for the menu", () => {
    const known = new Set(["sushi", "fisch", "sellerie", "curry"]);
    const found = (text: string) => [...mentions([doc(text)], known).keys()];
    expect(found("Sie wählen Sushi, einen Teller vom Griechen und ein Curry vom Inder.")).toEqual(
      [],
    );
    expect(found("C Eier · D Fisch · E Erdnüsse · F Soja · L Sellerie · M Senf")).toEqual([]);
    expect(found("Fisch mit Sellerie in Senfsoße")).toEqual(["fisch", "sellerie"]);
    // (one on each line, with their letters in front or on lines of their own)
    const all = ["Gluten", "Krebstiere", "Eier", "Fisch", "Erdnüsse", "Soja", "Milch", "Sellerie"];
    for (const list of [
      all.join("\n"),
      all.map((name, i) => `${i + 1}. ${name}`).join("\n"),
      all.map((name, i) => `${"abcdefgh"[i]}\n${name}`).join("\n"),
      "i) Sellerie\nj) Senf\nk) Sesam",
      "4. Fisch und Fischerzeugnisse — fish and products thereof",
      "Kann Spuren von Soja und Sellerie enthalten",
      "Allergene\nA Gluten\nC Eier\nD Fisch\nG Milch",
      "R Weichtiere (z.B. Muscheln, Fisch)",
      "Enthält Fisch",
      "Kann Fisch enthalten",
      "Unsere Speisen können Fisch enthalten",
      "In unserer Küche werden Fisch, Nüsse und Milch verarbeitet",
      "Bei Unverträglichkeit von Milch oder Fisch bitte Bescheid geben",
      "Bei Allergien gegen Nüsse, Fisch oder Milch sprechen Sie uns an",
      "Please tell us if you are allergic to Fisch or nuts",
      "Fisch D, Milch G, Ei C",
      "Fisch und daraus gewonnene Erzeugnisse",
      "Der Verzehr von rohem Fisch und Eiern kann ein gesundheitliches Risiko darstellen",
    ])
      expect(found(list), list).toEqual([]);
    for (const text of [
      "Hausgemachtes Curry und regionale Erzeugnisse",
      "Die Gewürze mahlen wir selbst und daraus entsteht unser Curry",
      "Curry (glutenhaltig) mit Reis",
      "Allergiker aufgepasst: unser Curry gibt es glutenfrei",
      "Curry mit Cashew (Unverträglichkeiten bitte angeben)",
    ])
      expect(found(text), text).toEqual(["curry"]);
    // (dishes with the same words, on a menu without prices)
    const dishes =
      "Sushi mit Sesam\nTofu mit Sesam\nLachs mit Senf\nCurry mit Milch\nEnte mit Soja";
    expect(found(dishes)).toEqual(["sushi", "curry"]);
    expect(found("Fleisch\nFisch\nVegetarisch\nCurry mit Milch\nSalate")).toEqual([
      "fisch",
      "curry",
    ]);
  });

  it("takes no house or song that is called like a dish, and no coffee's beans", () => {
    const known = new Set(["forelle", "bohnen"]);
    const found = (text: string) => [...mentions([doc(text)], known).keys()];
    for (const text of [
      "Das Gedicht „Die Forelle“ vertonte Franz Schubert.",
      "Unser Koch kommt aus dem Restaurant Zur Forelle in Musterstadt",
      "Unsere Kaffeerösterei\nWir suchen Bohnen, die Charakter haben",
    ])
      expect(found(text), text).toEqual([]);
    expect(found("Forelle Müllerin\nLammhaxe mit grünen Bohnen")).toEqual(["forelle", "bohnen"]);
  });

  it("takes no question and no other business's name for the menu", () => {
    const known = new Set(["pizza", "burger"]);
    const found = (text: string) => [...mentions([doc(text)], known).keys()];
    for (const text of [
      "Was ist Ihre Lieblings-Pizza?",
      "Ruff's Burger & Ciao Bella Hamburg",
      "Joe’s Pizza in Bergedorf",
    ])
      expect(found(text), text).toEqual([]);
    expect(found("Ruff's Burger ist nebenan. Bei uns gibt es Burger und Pizza")).toEqual([
      "burger",
      "pizza",
    ]);
  });

  it("learns dishes from menus, not what they are like", () => {
    const menu = ["Gebratene Nudeln small", "Süße Maultaschen täglich", "Weißwurst klassisch"].map(
      (name) => ({ name, text: name, course: "main" }) as Dish,
    );
    expect([...dishWords([menu, menu])].sort()).toEqual(["maultaschen", "nudeln", "weisswurst"]);
    // (what is in a dish is one too, if it is food; a sentence above a price is no name)
    const text = "Rostbraten mit traditioneller Note";
    const hunger = "Für den Hunger auf der Reise empfehlen wir unsere Brühe mit Einlage.";
    const plate = { name: "Teller Omas Art", text, course: "main" } as Dish;
    const words = dishWords([
      [plate, { ...plate, name: hunger, text: hunger }],
      [plate, { ...plate, name: hunger, text: hunger }],
    ]);
    expect(words).toContain("rostbraten");
    expect(words).not.toContain("hunger");
    expect(words).not.toContain("traditioneller");
    // (one menu is enough for a dish by its last part)
    const one = ["Schweinebraten", "Freiburger", "Glück"].map((name) => ({
      ...plate,
      name,
      text: name,
    }));
    expect([...dishWords([one])]).toEqual(["schweinebraten"]);
  });

  it("tells food from words that every website has", () => {
    const words = new Map([
      ["nicht", { eating: 146, others: 113 }],
      ["kaffee", { eating: 92, others: 25 }],
      ["dorade", { eating: 4, others: 3 }],
    ]);
    expect([...everyday(words, { eating: 268, others: 153 })]).toEqual(["nicht"]);
  });
});

describe("words that mean something else", () => {
  const has = (text: string, id: string) =>
    extractTraits(doc(text)).some((f) => f.type === "trait" && f.trait === id && f.value);
  it("knows a tea from a breakfast", () => {
    for (const text of [
      "English Breakfast 3 Glas | 3,10",
      "Schwarzer Tee (English Breakfast) 3,20 €",
      "Tee: Earl Grey, English Breakfast, Darjeeling 2,90 €",
      "Irish Breakfast 3,10",
      "Breakfast Tea 3",
    ])
      expect(has(text, "breakfast"), text).toBe(false);
    for (const text of [
      "Full English breakfast 9,50",
      "English Breakfast 11,50 €",
      "English Breakfast with eggs, bacon, toast and tea 8,50",
      "We serve English breakfast from 8 am",
      "Breakfast with coffee or tea",
      "Wir bieten Frühstück und English Breakfast Tea",
    ])
      expect(has(text, "breakfast"), text).toBe(true);
  });
  it("knows a trip's playground from the house's", () => {
    for (const text of [
      "Der Baggersee liegt an der Donau. Es gibt einen großen Spielplatz und ein Kiosk.",
      "Ausflugsziele\nBlautopf: mit Spielplatz und Kiosk",
    ])
      expect(has(text, "playArea"), text).toBe(false);
    for (const text of [
      "Ausflug mit Kindern? Unser Biergarten hat einen Spielplatz.",
      "Für Kinder gibt es eine Spielecke.",
    ])
      expect(has(text, "playArea"), text).toBe(true);
  });
  it("takes no delivery to offices for a place to work, and no firm for a group", () => {
    expect(has("Wir beliefern Büros und Coworking-Spaces in Ulm", "laptop")).toBe(false);
    expect(has("Versorge Dein Büro oder Co-Working-Space mit Salaten", "laptop")).toBe(false);
    expect(has("Coworking mit WLAN bei uns im Café", "laptop")).toBe(true);
    expect(has("Tochtergesellschaften von CASPER BIDCO", "groups")).toBe(false);
    expect(has("Gesellschaften bis 50 Personen", "groups")).toBe(true);
  });
});
