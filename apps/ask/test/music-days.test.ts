import { describe, expect, it } from "vitest";
import { isMusicOn } from "../src/music-days.ts";

const NAMES = ["mo", "tu", "we", "th", "fr", "sa", "su"];
const on = (quote: string, at?: string) =>
  NAMES.filter((_, day) => isMusicOn(quote, [day], at)).join(" ");

describe("the days with live music", () => {
  it("reads the days right beside the music", () => {
    for (const [quote, days] of [
      ["Jeden Freitag Live-Musik im Palast", "fr"],
      ["Bei uns gibt es jeden Freitag Live-Musik", "fr"],
      ["Every Friday live music at Mother's Bar", "fr"],
      ["Freitagabend Live-Musik", "fr"],
      ["Freitags ab 20 Uhr Live-Musik", "fr"],
      ["Live-Musik (freitags)", "fr"],
      ["Live-Musik, jeden Freitag", "fr"],
      ["Live-Musik – jeden Freitag", "fr"],
      ["Live-Musik gibt es jeden Samstag", "sa"],
      ["Concert live tous les vendredis", "fr"],
      ["Donnerstag – Samstag: Live-Musik", "th fr sa"],
      ["Live music Fri & Sat", "fr sa"],
      ["Live music on Friday, Saturday and Sunday", "fr sa su"],
      ["Live-Musik am Wochenende", "sa su"],
      ["Täglich Live-Musik ab 20.30 Uhr", "mo tu we th fr sa su"],
      ["Closed on Tuesday. Live music daily", "mo tu we th fr sa su"],
    ] as const)
      expect(on(quote), quote).toBe(days);
  });

  it("leaves out the days that belong to something else", () => {
    for (const [quote, days] of [
      ["Pub quiz on Tuesdays and live music on Fridays", "fr"],
      ["Dienstags Pub-Quiz und freitags Live-Musik", "fr"],
      ["Quiz Tuesdays – live music Fridays", "fr"],
      ["Live-Musik am Freitag und Quiz am Dienstag", "fr"],
      ["Open Tuesday to Sunday with live music on Fridays", "fr"],
      ["Montag bis Freitag geöffnet und samstags Live-Musik", "sa"],
      ["Open daily, live music on Fridays", "fr"],
      ["Täglich geöffnet – Live-Musik", ""],
      ["Täglich wechselnde Gerichte und Live-Musik", ""],
      ["Great beers, live music and Sunday roasts", ""],
      ["Enjoy a cold beer and live music in the sun", ""],
      ["Live music, Friday to Sunday open", ""],
      ["Happy Hour freitags, Live-Musik", ""],
      ["Live-Musik, Quiz und Karaoke", ""],
    ] as const)
      expect(on(quote), quote).toBe(days);
  });

  it("takes one date, some days and nearly every day for no promise", () => {
    for (const quote of [
      "Friday 13 March: live music with The Dubliners",
      "Vrijdag 14 maart livemuziek",
      "Vendredi 5 décembre concert live",
      "Freitag, 12. Dezember: Live-Musik",
      "Freitag 12/12 Live-Musik",
      "Live-Musik am ersten Freitag im Monat",
      "Jeden 2. Freitag Live-Musik",
      "Every other Friday live music",
      "This Friday live music",
      "Kommenden Freitag Live-Musik",
      "Letzten Freitag hatten wir Live-Musik",
      "Some Fridays live music",
      "Freitags gelegentlich Live-Musik",
      "Fast täglich Live-Musik",
      "Nicht jeden Freitag Live-Musik",
      "Außer freitags jeden Abend Live-Musik",
      "Jeden Freitag Live-Musik im Sommer",
    ])
      expect(on(quote), quote).toBe("");
  });

  it("minds the hour, and that one asks before it begins", () => {
    const sunday = "Every Sunday live music from 3 pm to 6 pm";
    expect(on(sunday)).toBe("su");
    expect(on(sunday, "15:00")).toBe("su");
    expect(on(sunday, "20:00")).toBe("");
    expect(on("Jeden Freitag Live-Musik ab 20.30 Uhr", "19:00")).toBe("fr");
    expect(on("Jeden Freitag Live-Musik ab 20.30 Uhr", "12:00")).toBe("");
    expect(on("Jeden Sonntag ab 11 Uhr Live-Musik", "19:00")).toBe("");
    expect(on("Fridays 9 - 11 pm live music", "21:00")).toBe("fr");
  });
});
