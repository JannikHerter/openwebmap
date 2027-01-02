/**
 * Asks a running stack how sure a connection is, and says whether its MOTIS can do that: one built
 * without our patches ignores the question (docs/hosting.md, "A new MOTIS").
 *
 *   node scripts/dev/check-chances.ts [http://localhost:8080]
 */
const [base = "http://localhost:8080"] = process.argv.slice(2);

const ask = async (path: string) => {
  const started = performance.now();
  const res = await fetch(`${base}/api/transit/v6/${path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  if (!res.ok) throw new Error(`${path.split("?")[0]}: ${res.status} ${text.slice(0, 200)}`);
  return { ms, body: JSON.parse(text) };
};

// (long-distance trains where the delays are measured, tomorrow at noon)
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const plan = await ask(
  `plan?${new URLSearchParams({
    fromPlace: "50.107149,8.663785",
    toPlace: "52.525589,13.369549",
    time: `${tomorrow}T11:00:00Z`,
    chances: "true",
  })}`,
);
const { chancesId, itineraries } = plan.body;
if (!chancesId) throw new Error("the plan has no chancesId: is the transit service older?");
const { ms, body } = await ask(`chances?id=${chancesId}`);
const known = body.trips.filter((t: { chances?: { likely?: string } }) => t.chances?.likely);
if (!known.length) throw new Error("no chances for any connection: MOTIS gave up");
console.log(
  `ok: ${known.length} of ${itineraries.length} connections, plan ${plan.ms} ms, chances ${ms} ms; the first one: ${JSON.stringify(known[0].chances)}`,
);
