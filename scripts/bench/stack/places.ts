// Cities the serving load test (load.ts) draws its trips from: the largest ones of every country
// of Europe with OSM roads, and per country at least one. weight ≈ how often it is drawn (~ the
// square root of its people in 100,000s, so that small countries get requests too).
import type { City } from "../valhalla-requests.ts";

const rows = `
de Berlin 13.405 52.52 6|de Hamburg 9.993 53.551 4|de München 11.576 48.137 4|de Köln 6.96 50.938 3|de Frankfurt 8.682 50.11 3|de Stuttgart 9.18 48.776 3|de Leipzig 12.374 51.34 2|de Dortmund 7.465 51.514 2|de Nürnberg 11.077 49.452 2|de Freiburg 7.842 47.999 1|de Rostock 12.1 54.092 1|de Kassel 9.479 51.312 1
nl Amsterdam 4.9 52.373 3|nl Rotterdam 4.479 51.922 2|nl Utrecht 5.121 52.091 2|nl Groningen 6.567 53.219 1|nl Maastricht 5.69 50.851 1
be Brussel 4.352 50.847 3|be Antwerpen 4.402 51.219 2|be Liège 5.571 50.633 1
lu Luxembourg 6.13 49.611 2|lu Esch 5.981 49.495 1|lu Ettelbruck 6.104 49.848 1
at Wien 16.374 48.208 4|at Graz 15.439 47.071 2|at Salzburg 13.055 47.8 1|at Innsbruck 11.394 47.268 1
ch Zürich 8.541 47.374 2|ch Genève 6.143 46.204 2|ch Bern 7.447 46.948 1|ch Lugano 8.951 46.004 1
li Vaduz 9.521 47.141 1
fr Paris 2.352 48.857 6|fr Lyon 4.836 45.764 3|fr Marseille 5.37 43.297 3|fr Toulouse 1.444 43.605 2|fr Bordeaux -0.579 44.838 2|fr Lille 3.057 50.629 2|fr Nantes -1.554 47.218 2|fr Strasbourg 7.752 48.573 1|fr Clermont-Ferrand 3.087 45.777 1
mc Monaco 7.42 43.738 1
gb London -0.128 51.507 6|gb Birmingham -1.89 52.486 3|gb Manchester -2.243 53.481 2|gb Glasgow -4.251 55.861 2|gb Bristol -2.587 51.454 1|gb Belfast -5.93 54.597 1
ie Dublin -6.26 53.35 3|ie Cork -8.47 51.898 1
es Madrid -3.704 40.417 5|es Barcelona 2.169 41.387 4|es Valencia -0.376 39.47 2|es Sevilla -5.984 37.389 2|es Bilbao -2.935 43.263 1
pt Lisboa -9.139 38.722 3|pt Porto -8.629 41.158 2
ad Andorra 1.522 42.507 1
it Roma 12.496 41.903 5|it Milano 9.19 45.464 4|it Napoli 14.268 40.852 3|it Torino 7.687 45.07 2|it Bologna 11.343 44.494 1|it Palermo 13.361 38.116 2
mt Birkirkara 14.462 35.897 1
dk København 12.568 55.676 3|dk Aarhus 10.204 56.163 1
se Stockholm 18.069 59.329 3|se Göteborg 11.975 57.709 2|se Umeå 20.263 63.826 1
no Oslo 10.752 59.914 2|no Bergen 5.322 60.391 1|no Trondheim 10.395 63.431 1
fi Helsinki 24.938 60.17 2|fi Oulu 25.466 65.012 1
is Reykjavík -21.942 64.146 1
ee Tallinn 24.754 59.437 2
lv Riga 24.105 56.95 2
lt Vilnius 25.28 54.687 2|lt Kaunas 23.904 54.898 1
pl Warszawa 21.012 52.23 4|pl Kraków 19.945 50.065 3|pl Wrocław 17.038 51.108 2|pl Gdańsk 18.646 54.352 2|pl Poznań 16.925 52.406 2
cz Praha 14.438 50.076 3|cz Brno 16.607 49.195 2
sk Bratislava 17.107 48.149 2|sk Košice 21.258 48.72 1
hu Budapest 19.04 47.498 4|hu Debrecen 21.624 47.532 1
si Ljubljana 14.506 46.051 1
hr Zagreb 15.982 45.815 2|hr Split 16.44 43.508 1
ba Sarajevo 18.413 43.856 1
rs Beograd 20.457 44.787 3
me Podgorica 19.263 42.441 1
mk Skopje 21.428 41.998 2
al Tirana 19.818 41.328 2
gr Athina 23.728 37.984 4|gr Thessaloniki 22.944 40.64 2
bg Sofia 23.322 42.698 3|bg Varna 27.915 43.214 1
ro București 26.103 44.427 4|ro Cluj-Napoca 23.624 46.771 1
md Chișinău 28.858 47.011 2
ua Kyiv 30.523 50.45 4|ua Lviv 24.03 49.84 2
cy Nicosia 33.382 35.186 1
by Minsk 27.562 53.902 3
`;

export interface CountryCity extends City {
  country: string;
}

export const EUROPE: CountryCity[] = rows
  .split(/[|\n]/)
  .filter(Boolean)
  .map((row) => {
    const [country = "", name = "", lon, lat, weight] = row.split(" ");
    return { country, name, at: [Number(lon), Number(lat)], weight: Number(weight) };
  });

/** "de nl be" or "all" → the cities of those countries. */
export function citiesOf(countries: string): CountryCity[] {
  if (countries.trim() === "all") return EUROPE;
  const wanted = countries.trim().toLowerCase().split(/\s+/);
  const unknown = wanted.filter((w) => !EUROPE.some((c) => c.country === w));
  if (unknown.length) throw new Error(`no cities for: ${unknown.join(" ")}`);
  return EUROPE.filter((c) => wanted.includes(c.country));
}
