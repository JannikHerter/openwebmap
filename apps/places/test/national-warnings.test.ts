import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { parseAnm } from "../src/weather/anm.ts";
import { WarningStore } from "../src/weather/dwd.ts";
import { MeteoAlarm } from "../src/weather/meteoalarm.ts";
import { NationalWarnings } from "../src/weather/national.ts";
import { AEMET, aemetPublication, FMI, parseAemet, parseFmi } from "../src/weather/national-cap.ts";

// Trimmed structure of the national publications of 27 December. Artificial warnings.
const issued = "2026-12-27T07:45:01Z";
const now = Date.parse(issued);
const expires = "2026-12-27T11:00:00Z";
const end = Date.parse(expires);
const sender = "urn:oid:2.49.0.0.246.0";
function alert(id: string, level = "Moderate", type = "Alert", previous = "", es = false) {
  const who = es ? "http://www.aemet.es" : sender;
  const info = (lang: string, title: string) => `<info>
    <language>${lang}</language><severity>${level}</severity>
    <eventCode><valueName>${es ? "AEMET-Meteoalerta fenomeno" : "profile:cap:https://alerts.fmi.fi/cap/profile/v1.1.0"}</valueName>
    <value>${es ? "CO;Costeros" : "trafficWeather"}</value></eventCode>
    <onset>2026-12-27T09:00:00+01:00</onset><expires>${expires}</expires>
    <headline>${title}</headline><area>${
      es
        ? "<polygon>42,3 42,4 43,4 42,3</polygon><polygon>40,1 40,2 41,2 40,1</polygon>"
        : "<polygon>60,24 61,24 61,25 60,24</polygon>"
    }</area>
  </info>`;
  return `<alert><identifier>${id}</identifier><sender>${who}</sender><sent>${issued}</sent>
    <status>Actual</status><msgType>${type}</msgType><scope>Public</scope>
    ${previous ? `<references>${who},${previous},${issued}</references>` : ""}
    ${type === "Cancel" ? "" : info(es ? "es-ES" : "fi-FI", es ? "Costeros" : "Liikennesää") + info("en-GB", es ? "Coastal event" : "Driving conditions")}
    </alert>`;
}
const fmi = (...alerts: string[]) =>
  `<feed><id>${FMI}</id><updated>${issued}</updated>${alerts
    .map(
      (a) =>
        `<entry><id>${a.match(/<identifier>([^<]+)/)?.[1]}</id><content type="text/xml">${a}</content></entry>`,
    )
    .join("")}</feed>`;

it("replaces Finnish alerts across languages and drops cancelled or expired ones in any order", () => {
  const first = alert("first");
  const next = alert("next", "Extreme", "Update", "first");
  const cancel = alert("cancel", "", "Cancel", "next");
  const active = parseFmi(fmi(next, first, cancel.replace("Actual", "Test")), now);
  expect(active.warnings.map((w) => w.warning)).toMatchObject([
    {
      id: "fmi:next:0",
      group: "ROAD",
      severity: "extreme",
      source: "fmi",
      lang: "fi",
      headline: "Liikennesää",
      translations: { en: { headline: "Driving conditions" } },
      onset: "2026-12-27T08:00:00.000Z",
    },
  ]);
  expect(parseFmi(fmi(cancel, next, first), now).warnings).toEqual([]);
  expect(parseFmi(fmi(first, alert("green", "Minor", "Update", "first")), now).warnings).toEqual(
    [],
  );
  expect(parseFmi(fmi(first), end).warnings).toEqual([]);
  expect(
    parseFmi(fmi(first.replaceAll("trafficWeather", "seaWind")), now).warnings[0]?.warning.group,
  ).toBe("WIND");
  expect(() => parseFmi(fmi(first.replaceAll("60,24", "24,60")), now)).toThrow("polygon");
  expect(() => parseFmi(fmi(first.replaceAll(expires, "")), now)).toThrow("time range");
});

// As in the complete AFAE file: plain XML members, each padded to a whole block.
function archive(...xml: string[]) {
  const files = xml.map((s, i) => {
    const data = Buffer.from(s);
    const file = Buffer.alloc(512 + Math.ceil(data.length / 512) * 512);
    file.write(`Z_CAP_C_LEMM_20261227074501_AFAZ${i}.xml`);
    file.write(data.length.toString(8).padStart(11, "0"), 124);
    file.fill(32, 148, 156);
    file[156] = 48;
    file.write(
      `${file
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
      148,
    );
    data.copy(file, 512);
    return file;
  });
  return gzipSync(Buffer.concat([...files, Buffer.alloc(1024)]));
}
const url =
  "https://www.aemet.es/documentos_d/eltiempo/prediccion/avisos/cap/Z_CAP_C_LEMM_20261227074501_AFAE.tar.gz";
const atom = `<feed><id>https://www.aemet.es/es/eltiempo/prediccion/avisos</id><updated>${issued}</updated><entry><link href="${url}"/></entry></feed>`;
const spain = archive(
  alert("coast", "Severe", "Alert", "", true),
  alert("clear", "Minor", "Alert", "", true),
);

it("fetches only the complete national archive and keeps both parts of a coastal alert", async () => {
  expect(() =>
    aemetPublication(atom.replace("www.aemet.es/documentos", "example.com/documentos"), now),
  ).toThrow();
  expect(() => parseAemet(spain.subarray(0, -10), now, now)).toThrow();
  const requests: string[] = [];
  const impl = (async (input: string) => {
    requests.push(input);
    return new Response(input === AEMET ? atom : new Uint8Array(spain));
  }) as typeof fetch;
  const national = new NationalWarnings(["es"], "test", impl);
  const all = new WarningStore("test", impl, [], {
    national,
    store: new MeteoAlarm([], "test"),
    own: [],
    asked: [],
  });
  await national.poll(now);
  await national.poll(now + 300_000);
  expect(requests).toEqual([AEMET, url, AEMET]);
  const id = "aemet:coast:0";
  for (const [x, y] of [
    [3.8, 42.2],
    [1.8, 40.2],
  ] as const)
    expect(all.at([[x, y]], now).warnings).toMatchObject([
      {
        id,
        source: "aemet",
        lang: "es",
        severity: "severe",
        group: "COASTAL",
        issuer: "Fuente: AEMET",
      },
    ]);
  expect(all.at([[2.5, 41.5]], now).warnings).toEqual([]);
  expect(all.onMap(["es"], ["meteoalarm"], { now }).warnings).toEqual([]);
  expect(all.onMap(["es"], ["aemet"], { now }).warnings).toMatchObject([{ id }]);
  expect(all.areasOf([id], now).areas[0]).toHaveLength(2);
  expect(all.areasOf([id], end).warnings).toEqual([]);
  expect(all.at([[3.8, 42.2]], end).warnings).toEqual([]);
  national.serve([]);
  expect([...national.warnings(now)]).toEqual([]);
});

it("retains the last good publication through errors but clears on a newer empty snapshot", async () => {
  let body = fmi(alert("initial"));
  const national = new NationalWarnings(["fi"], "test", async () => new Response(body));
  await national.poll(now);
  for (const broken of [
    "<feed>",
    fmi().replace(issued, "2026-12-27T07:00:00Z"),
    fmi(alert("new")).replace("<id>new", "<id>wrong"),
  ]) {
    body = broken;
    await national.poll(now + 300_000);
    expect(national.mapFeeds(now)[0]?.checked).toBe(now);
    expect([...national.warnings(now)]).toHaveLength(1);
    expect([...national.warnings(end)]).toEqual([]);
  }
  body = fmi().replace(issued, "2026-12-27T07:50:01Z");
  await national.poll(now + 300_000);
  expect([...national.warnings(now + 300_000)]).toEqual([]);
});

it("requires a matching Romanian text warning and GIS alert, retaining gaps for the rest", () => {
  const status = { status: "ok", checked_at: issued, n_warnings: 1 };
  const common = { status: "active", onset: issued, expires };
  const hazard = "Ceață densă";
  const text = {
    ...common,
    id: "429b469506d17961",
    feed: "nowcasting",
    level: 1,
    level_name: "galben",
    area_text: "Timiș<br>",
    phenomena: hazard,
  };
  const gis = {
    ...common,
    id: "adada97c4f636f4d",
    feed: "nowcasting_gis",
    level: 0,
    geometry_source: "feed",
    message_text: "Timiş",
    extra: { raw_fields: { avertizareNivelDenumire: "Galben", fenomenAvertizat: hazard } },
  };
  const read = () =>
    parseAnm(
      JSON.stringify({
        type: "FeatureCollection",
        generated_at: issued,
        source_status: { nowcasting: status, nowcasting_gis: status },
        features: [
          { properties: text, geometry: null },
          {
            properties: gis,
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [21, 45],
                  [22, 45],
                  [22, 46],
                  [21, 45],
                ],
              ],
            },
          },
        ],
      }),
      now,
    );
  expect(read()).toMatchObject({
    warnings: [
      { warning: { severity: "moderate", group: "FOG", lang: "ro", description: "Timiş" } },
    ],
    missing: [],
  });
  text.level_name = "roșu";
  expect(read()).toMatchObject({ warnings: [], missing: [end, end] });
  text.level_name = "galben";
  text.area_text = "Alba";
  expect(read().warnings).toEqual([]);
  status.status = "error";
  expect(read).toThrow("incomplete");
});
