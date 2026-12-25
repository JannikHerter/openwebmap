import { expect, it } from "vitest";
import { takeClock } from "../src/parse/clock.ts";

const read = (q: string) => {
  const { rest: _, said: _said, unsure, ...clock } = takeClock(q);
  return unsure.length ? { ...clock, unsure } : clock;
};

it("moves an hour into the evening only if the words beside it say so", () => {
  for (const [at, questions] of [
    [
      "20:00",
      "heute Abend um 8 Uhr|um 8 Uhr abends|heute Abend um 8|heute Abend, um 8 Uhr|heute Abend (8 Uhr)|Freitagabend 8 Uhr|heute Abend in Ulm um 8 Uhr|ce soir à 8h|à 8h du soir|vanavond om 8 uur|zaterdagavond om 8 uur|tonight at 8:00|dinner at 8:00|heute Abend draußen um 8 Uhr|tonight Italian restaurant at 8:00|um 20 am Samstag|Friday night at 8|20 Uhr|8 pm",
    ],
    [
      "08:00",
      "um 8 Uhr|um 8 Uhr morgens|morgens um 8|Sonntag früh um 8|8 am tonight|morgen um 8 Uhr|8h du matin|um 8 am Samstag|Frühstück um 8 Uhr|petit déjeuner à 8h|8 am Sat|Kids Museum 8 am Near Me",
    ],
    ["20:30", "ce soir à 20h30|resto à 20h30|dès 20H30"],
    ["16:00", "heute Nachmittag um 4 Uhr|this afternoon at 4:00|cet après-midi à 4h|um 16 Uhr"],
    ["02:00", "heute Nacht um 2 Uhr|nachts um 2|um 2 Uhr"],
    ["23:00", "heute Nacht um 11 Uhr|heute Abend um 11"],
    ["01:00", "bar tonight at 1:00|heute Abend um 1 Uhr"],
    ["00:00", "heute Abend um 12|heute Nacht um 12 Uhr"],
    ["12:00", "mittags um 12 Uhr|um 12 Uhr"],
    ["13:00", "mittags um 1|lunch at 1:00|Mittagessen um 1 Uhr|déjeuner à 1h|demain midi à 1h"],
  ] as const)
    for (const q of questions.split("|")) expect(read(q), q).toEqual({ at });
});

it("reads until when", () => {
  for (const [q, clock] of [
    ["heute Abend bis 2 Uhr", { until: "02:00" }],
    ["heute Abend bis 10 Uhr", { until: "22:00" }],
    ["heute Abend bis 12 Uhr", { until: "00:00" }],
    // the next morning: the night before it is meant
    ["heute Abend bis 5 Uhr", { at: "23:00", until: "05:00" }],
    ["bar open tonight until 5:00", { at: "23:00", until: "05:00" }],
    ["heute Nacht bis 8 Uhr offen", { at: "23:00", until: "08:00" }],
    ["la nuit jusqu'à 8h", { at: "23:00", until: "08:00" }],
    ["heute Abend von 22 Uhr bis 6 Uhr", { at: "22:00", until: "06:00" }],
    ["tonight from 7:00 to 9:30", { at: "19:00", until: "21:30" }],
    ["14:00-16:00", { at: "14:00", until: "16:00" }],
    ["museum open from 9:00 to 5:00", { at: "09:00", until: "17:00" }],
    ["Museum von 10 Uhr bis 5 Uhr", { at: "10:00", until: "17:00" }],
    ["von 12 Uhr bis 2 Uhr", { at: "12:00", until: "14:00" }],
    ["heute Abend von 7 Uhr bis 10 Uhr", { at: "19:00", until: "22:00" }],
    ["ce soir de 7h à 9h", { at: "19:00", until: "21:00" }],
    ["vormittags bis 1 Uhr", { until: "13:00" }],
    ["Club Samstag Nacht bis 6 Uhr morgens", { at: "23:00", until: "06:00" }],
    ["tonight open until 5 am", { at: "23:00", until: "05:00" }],
    ["von 9 Uhr bis 11 Uhr", { at: "09:00", until: "11:00" }],
    ["Bar von 20 Uhr bis 3 Uhr morgens", { at: "20:00", until: "03:00" }],
    ["bar open until 3:00 in the morning", { until: "03:00" }],
    ["bar ouvert jusqu'à 4h du matin", { until: "04:00" }],
    ["Bar open 11:00 - 01:00", { at: "11:00", until: "01:00" }],
    ["Pubs Open Until 12 am Near Me", { until: "00:00" }],
    ["von 20:00 bis 03:00 morgens", { at: "20:00", until: "03:00" }],
    ["bar open 9 pm - 2 am Near Me", { at: "21:00", until: "02:00" }],
  ] as const)
    expect(read(q), q).toEqual(clock);
});

it("hands back an hour nobody can place", () => {
  for (const [q, left] of [
    ["Hotel heute Nacht mit Frühstück um 8:00", ["8:00"]],
    ["Hotel heute Nacht, um 8 Uhr Frühstück", ["8 Uhr"]],
    ["Hotel tonight with bakery open at 7:00", ["7:00"]],
    ["Bäcker mit Mittagstisch ab 6 Uhr", ["6 Uhr"]],
    ["bakery with lunch from 6:30", ["6:30"]],
    ["Lunch und Dinner ab 11 Uhr", ["11 Uhr"]],
    ["hotel tonight with breakfast at 8:00", ["8:00"]],
    ["Frühstück um 9 Uhr nach der Nacht", ["9 Uhr"]],
    ["Bäcker um 7 Uhr oder abends", ["7 Uhr"]],
    ["Café um 9 Uhr, abends Kino", ["9 Uhr"]],
    ["heute Abend um 4", ["4"]],
    ["dinner tomorrow at 7:30", ["7:30"]],
    ["diner morgen om 8 uur", ["8 uur"]],
    ["museum until 5 pm, then a bar until 1 am", ["1 am"]],
    ["Kino um 8 Uhr abends, danach Café um 10 Uhr", ["10 Uhr"]],
    ["von 10:00 bis 12:00 und 14:00 bis 16:00", ["14:00", "16:00"]],
    ["Bar heute Abend mit Livemusik bis 12 Uhr", ["12 Uhr"]],
    ["bar tonight with live music until 12:30", ["12:30"]],
    ["bar ce soir avec terrasse jusqu'à 12h", ["12h"]],
    ["cafe open this afternoon until 04:30", ["04:30"]],
    ["restaurant tonight until 09:00", ["09:00"]],
    ["restaurant for lunch 12:30 - 02:00", ["02:00"]],
    ["museum open from 09:00 to 05:00", ["05:00"]],
    ["Brunch bis 02:00", ["02:00"]],
  ] as const)
    expect(takeClock(q).unsure, q).toEqual(left);
  // without a part of the day a bare number is no hour at all
  expect(takeClock("restaurant at 7")).toEqual({ rest: "restaurant at 7", said: [], unsure: [] });
  expect(takeClock("Spielplatz für Kinder ab 3 heute Nachmittag")).toMatchObject({ unsure: [] });
  for (const q of ["Kinder bis 6 heute Nachmittag", "kids until 6 this evening"])
    expect(takeClock(q)).toEqual({ rest: q, said: [], unsure: [] });
  // after an evening "and at nine?" may be either
  expect(takeClock("und um 9 Uhr?", "20:00").unsure).toEqual(["9 Uhr"]);
  expect(takeClock("und um 21 Uhr?", "20:00").at).toBe("21:00");
});

/** Sentences made from a time: each has to be read as that time, or as an hour nobody can place. */
it("never reads another time than the one a sentence was made from", () => {
  const H24 = [...Array(24).keys()];
  const between = (from: number, to: number) =>
    H24.filter((h) => (h - from + 24) % 24 <= (to - from + 24) % 24);
  const twelve = (h: number) => h % 12 || 12;
  // the phrase, `H` for the hour, and the hours it can mean
  const says: Array<[string, number[], number[]]> = [
    // phrase, to begin at, to end at
    ["am Morgen H|H morgens|morgens H|Sonntag früh H", between(5, 11), []],
    [
      "H in the morning|this morning H|H du matin|ce matin H|'s ochtends H|H 's ochtends",
      between(5, 11),
      [],
    ],
    ["H morgens|H in the morning|H du matin|H 's ochtends", [], between(1, 11)],
    [
      "mittags H|H mittags|Mittagessen H|lunch H|H for lunch|déjeuner H|demain midi H",
      [12, 13, 14],
      [13, 14, 15],
    ],
    [
      "nachmittags H|heute Nachmittag H|H nachmittags|this afternoon H|H in the afternoon|cet après-midi H|'s middags H",
      between(13, 18),
      between(14, 18),
    ],
    [
      "heute Abend H|H abends|Samstagabend H|abends in Ulm H|Friday evening H|H in the evening|ce soir H|H du soir|vanavond H|H 's avonds",
      between(17, 23),
      between(20, 24 % 24),
    ],
    ["tonight H|Friday night H|H tonight|tonight near me H", between(19, 23), between(21, 2)],
    ["heute Nacht H|H nachts|la nuit H|'s nachts H", between(22, 4), between(0, 6)],
    ["dinner H|Abendessen H|dîner H|avondeten H", between(17, 21), []],
  ];
  const around = [
    "",
    " in Ulm",
    " near me",
    " With Live Music",
    " mit Kindern",
    " am Samstag",
    ", vegan",
  ];
  const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const typed = (h: number, exact: boolean) =>
    exact
      ? [clock(h), ...(h > 12 ? [`${h} Uhr`, `${h}h`] : [])]
      : ["Uhr", "h", " uur", " o'clock"].map((u) => `${twelve(h)}${u}`.replace("Uhr", " Uhr"));
  let read = 0;
  let all = 0;
  const wrong: string[] = [];
  const seen = new Set<string>();
  /** `either`: "08:00" may be the evening's, handing it back is as good as reading it. */
  const check = (q: string, want: { at?: string; until?: string }, either = false) => {
    const key = `${q} ${want.at} ${want.until}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (!either) all++;
    const got = takeClock(q);
    if (got.unsure.length) return;
    // (with only an end in the small hours, the night before it goes along)
    const at =
      want.at ?? (got.at === "23:00" && want.until && want.until < "12:00" ? "23:00" : undefined);
    if (got.at === at && got.until === want.until) read += either ? 0 : 1;
    else
      wrong.push(
        `${q}: ${got.at ?? ""}–${got.until ?? ""}, not ${want.at ?? ""}–${want.until ?? ""}`,
      );
  };
  for (const more of around) {
    for (const [phrases, begins, ends] of says)
      for (const phrase of phrases.split("|")) {
        const say = (words: string) => `Restaurant ${phrase.replace("H", words)}${more}`;
        for (const h of begins)
          for (const time of [...typed(h, false), ...typed(h, true)])
            for (const word of ["um", "at", "à", "om"]) {
              check(say(`${word} ${time}`), { at: clock(h) });
              if (more.length > 8) continue;
              check(say(`mit Livemusik ${word} ${time}`), { at: clock(h) }, true);
              // "08:00" on a clock of twelve hours
              check(say(`${word} ${clock(twelve(h))}`), { at: clock(h) }, true);
            }
        for (const h of ends)
          for (const time of [...typed(h, false), ...typed(h, true)])
            for (const word of ["bis", "until", "jusqu'à", "tot"]) {
              check(say(`${word} ${time}`), { until: clock(h) });
              if (more.length > 8) continue;
              check(say(`with live music ${word} ${time}`), { until: clock(h) }, true);
              check(say(`${word} ${clock(twelve(h))}`), { until: clock(h) }, true);
            }
      }
    for (const h of H24) {
      const pm = `${twelve(h)} ${h < 12 ? "am" : "pm"}`;
      for (const word of ["at", "from", "around"])
        check(`Bar ${word} ${pm}${more}`, { at: clock(h) });
      check(`Bar until ${pm}${more}`, { until: clock(h) });
      // a span on the 24 hour clock, and one whose end is the next such hour
      for (const n of [1, 3, 6, 9, 11]) {
        const to = (h + n) % 24;
        const want = { at: clock(h), until: clock(to) };
        check(`Bar ${clock(h)} - ${clock(to)}${more}`, want);
        check(`Bar von ${clock(h)} bis ${clock(to)}${more}`, want);
        check(`Bar from ${pm} to ${twelve(to)} ${to < 12 ? "am" : "pm"}${more}`, want);
        if (h > 12) check(`Bar von ${h} Uhr bis ${twelve(to)} Uhr${more}`, want);
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(read / all).toBeGreaterThan(0.85);
}, 60_000);
