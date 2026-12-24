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
      "um 8 Uhr|um 8 Uhr morgens|morgens um 8|Sonntag früh um 8|8 am tonight|morgen um 8 Uhr|8h du matin|um 8 am Samstag|Frühstück um 8 Uhr|petit déjeuner à 8h|Hotel heute Nacht, um 8 Uhr Frühstück",
    ],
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
  ] as const)
    expect(read(q), q).toEqual(clock);
});

it("hands back an hour nobody can place", () => {
  for (const [q, left] of [
    ["Hotel heute Nacht mit Frühstück um 8:00", ["8:00"]],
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
  ] as const)
    expect(takeClock(q).unsure, q).toEqual(left);
  // without a part of the day a bare number is no hour at all
  expect(takeClock("restaurant at 7")).toEqual({ rest: "restaurant at 7", said: [], unsure: [] });
  expect(takeClock("Spielplatz für Kinder ab 3 heute Nachmittag")).toMatchObject({ unsure: [] });
  // after an evening "and at nine?" may be either
  expect(takeClock("und um 9 Uhr?", "20:00").unsure).toEqual(["9 Uhr"]);
  expect(takeClock("und um 21 Uhr?", "20:00").at).toBe("21:00");
});
