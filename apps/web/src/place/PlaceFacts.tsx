import type { PlaceFacts as Known } from "@openwebmap/shared";
import { useDistances } from "../lib/DistanceSettings.tsx";
import type { Place } from "../search/photon.ts";
import { cardFacts, factLabel, factValue } from "./facts.ts";

/** Up to four facts: how high, how old, by whom, how many people. */
export function PlaceFacts({ place, known }: { place: Place; known: Known | undefined }) {
  const { units } = useDistances();
  const facts = cardFacts(place, known);
  if (!facts.length) return null;
  return (
    <div className="place-facts">
      <dl>
        {facts.map((fact) => (
          <div key={fact.id}>
            <dt className="muted">{factLabel(fact)}</dt>
            <dd>
              <bdi>{factValue(fact, units)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {known ? (
        <a className="muted" href={known.url} target="_blank" rel="noopener noreferrer">
          Wikidata
        </a>
      ) : null}
    </div>
  );
}
