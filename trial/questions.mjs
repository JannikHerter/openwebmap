// Pairs of searches in the same town, for sim.mjs: node questions.mjs GEOCODER > pairs.json
// Real places near some towns, from the geocoder's /reverse: names, streets, addresses, with and without the town.
const [, , server] = process.argv;
const towns = `Amsterdam 4.895 52.370;Utrecht 5.121 52.091;Groningen 6.567 53.219;Eindhoven 5.478 51.441;Maastricht 5.691 50.851;Zwolle 6.094 52.512;Middelburg 3.611 51.499;Apeldoorn 5.970 52.212;Assen 6.562 52.993;Brussels 4.352 50.847;Antwerpen 4.402 51.219;Gent 3.725 51.054;Liege 5.571 50.633;Hasselt 5.338 50.931;Namur 4.867 50.467;Bastogne 5.716 50.004;Luxembourg 6.130 49.611;Clervaux 6.031 50.055;Koeln 6.958 50.941;Duesseldorf 6.773 51.227;Muenster 7.626 51.962;Aachen 6.084 50.776;Trier 6.641 49.757;Koblenz 7.594 50.357;Siegen 8.017 50.875;Osnabrueck 8.047 52.279;Kleve 6.139 51.788;Dortmund 7.466 51.514;Marburg 8.767 50.808;Pruem 6.424 50.208`
  .split(";").map((l) => l.split(" "));
let seed = 42;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (list) => list[Math.floor(random() * list.length)];
const out = [];
for (const [town, lon, lat] of towns) {
  const all = [];
  for (const [dx, dy] of [[0, 0], [0.02, 0.01], [-0.02, 0.01], [0.01, -0.02], [-0.03, -0.02]]) {
    const r = await (await fetch(`${server}/reverse?lon=${+lon + dx}&lat=${+lat + dy}&radius=3&limit=50`)).json();
    all.push(...(r.features ?? []).map((f) => f.properties));
  }
  const named = all.filter((p) => p.name && p.name.length >= 5 && p.name.length <= 28);
  const streets = [...new Set(all.map((p) => p.street).filter(Boolean))];
  const houses = all.filter((p) => p.street && p.housenumber && p.city);
  const kinds = [
    () => named.length && pick(named).name,
    () => { const p = named.length && pick(named); return p && `${p.name} ${p.city ?? ""}`.trim(); },
    () => houses.length && ((p) => `${p.street} ${p.housenumber}, ${p.city}`)(pick(houses)),
    () => streets.length && pick(streets),
  ];
  // two pairs a town: all kinds take their turn as the first and as the second search
  for (let i = 0; i < 2; i++) {
    const n = out.length, q = [kinds[n % 4](), kinds[(n + 1 + (n >> 2)) % 4]()];
    if (q[0] && q[1] && q[0] !== q[1]) out.push({ town, lang: "de", zoom: 14, lon: +lon, lat: +lat, q });
  }
}
console.error(out.length, "pairs");
console.log(JSON.stringify(out, null, 1));
