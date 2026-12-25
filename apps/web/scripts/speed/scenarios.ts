/** What a visitor does, one after the other in the same page. */
import { APP_SEARCH_BOX } from "./page.ts";
import { type Session, WATCHED } from "./simulate.ts";

/** The map has drawn every tile of the view and stands still. */
export const SHARP = "map && !map.isMoving() && map.loaded() && map.areTilesLoaded()";

const CITIES = [
  { name: "Köln", lon: 6.9583, lat: 50.9413, query: "Rijksmuseum" },
  { name: "Amsterdam", lon: 4.8925, lat: 52.3728, query: "Brandenburger Tor" },
  { name: "München", lon: 11.5755, lat: 48.1374, query: "Atomium" },
] as const;
export type City = (typeof CITIES)[number];
export const MAX_ROUNDS = CITIES.length;
export const cityOf = (round: number) => CITIES[round % CITIES.length] as City;
const nextTo = (city: City) => cityOf(CITIES.indexOf(city) + 1);

const jump = (s: Session, city: City, zoom: number) =>
  s.evaluate(
    `void map.jumpTo({ center: [${city.lon}, ${city.lat}], zoom: ${zoom}, pitch: 0, bearing: 0 })`,
  );

const home = (city: City) => `/#map=15/${city.lat}/${city.lon}`;

/** These scenarios, on a page that is open. */
export async function visit(s: Session, city: City, names: string[]) {
  if (!names.includes("load")) {
    await s.open(home(city));
    await s.until("", SHARP);
  }
  // load comes first, wherever it was named
  for (const [name, run] of Object.entries(SCENARIOS)) if (names.includes(name)) await run(s, city);
}

/** Which of them measures this: load does a reload too. */
export const partOf = (scenario: string) =>
  ({ reload: "load", typing: "search", result: "search" })[scenario] ?? scenario;

export const SCENARIOS: Record<string, (s: Session, city: City) => Promise<void>> = {
  async load(s, city) {
    await s.scenario("load", async () => {
      await s.open(home(city));
      await s.until("map drawn", SHARP);
    });
    await s.scenario("reload", async () => {
      await s.reload();
      await s.until("map drawn", SHARP);
    });
    // noted by themselves: without them, nobody would miss them
    for (const name of ["load", "reload"])
      for (const seen of Object.keys(WATCHED))
        if (!s.samples[name]?.times[seen]) throw new Error(`${name}: never seen: ${seen}`);
  },
  async jump(s, city) {
    await s.scenario("jump", async () => {
      await jump(s, nextTo(city), 16);
      await s.until("map drawn", SHARP);
    });
  },
  async zoom(s, city) {
    await jump(s, city, 13);
    await s.until("", SHARP);
    await s.scenario("zoom", async () => {
      // a wheel on a phone's screen moves the map less than a level
      if (s.mobile) await s.evaluate("void map.zoomTo(map.getZoom() + 2, { duration: 400 })");
      else await s.wheel(10);
      await s.until("map drawn", SHARP);
    });
  },
  async pan(s, city) {
    await jump(s, city, 15);
    await s.until("", SHARP);
    await s.scenario("pan", async () => {
      await s.drag(s.mobile ? -200 : -700, s.mobile ? -60 : -200);
      await s.until("map drawn", SHARP);
    });
  },
  async search(s, city) {
    const option = `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes(${JSON.stringify(city.query)}))`;
    // apart from the flight that follows, in which the work of a few keys would go unnoticed
    await s.scenario("typing", async () => {
      await s.click(APP_SEARCH_BOX);
      await s.type(city.query);
      await s.until("suggestion", option);
    });
    await s.scenario("result", async () => {
      // as a click does it, wherever the list has scrolled to
      await s.evaluate(`void ${option}.click()`);
      await s.until("card", `document.querySelector('article, [role="article"]')`);
      await s.until("map there", SHARP);
    });
    await s.press("Escape");
  },
  async click(s, city) {
    await jump(s, city, 17.5);
    await s.until("", SHARP);
    // labels are placed some frames after the tiles are there
    await s.wait(1000);
    const place = await s.evaluate<{ x: number; y: number }>(`(() => {
      const { left, top, width, height } = map.getCanvas().getBoundingClientRect();
      for (const f of map.queryRenderedFeatures({ layers: ["pois"] })) {
        if (f.geometry.type !== "Point" || !f.properties.name) continue;
        const { x, y } = map.project(f.geometry.coordinates);
        // away from the panels and the controls
        if (x > width * ${s.mobile ? 0.15 : 0.4} && x < width * 0.8 && y > 150 && y < height * ${s.mobile ? 0.5 : 0.8})
          return { x: left + x, y: top + y };
      }
    })()`);
    if (!place) throw new Error(`no named place in view at ${city.name}`);
    await s.scenario("click", async () => {
      await s.click(place);
      await s.until("card", `document.querySelector('article, [role="article"]')`);
    });
    await s.press("Escape");
  },
};
