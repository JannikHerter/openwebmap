import { Fragment } from "react";
import { t } from "../lib/i18n.ts";
import { namesInBothScripts } from "../lib/latin.ts";
import { isApproximate } from "../place/approximate.ts";
import type { Place } from "../search/photon.ts";

/** In a single line of detail, show that the position is uncertain before offering directions. */
export function placeDetail(place: Place) {
  if (isApproximate(place)) return t("importRoughAddress");
  return place.address ? (
    <AddressText key="address" text={place.address} country={place.country} />
  ) : null;
}

/**
 * "Europaplatz 1, 10557 Berlin, ألمانيا" with each part in its own direction: in Arabic the
 * Latin parts would otherwise run together and the comma before "ألمانيا" end up beside
 * "Europaplatz". Names in Greek or Cyrillic letters have their Latin spelling beside them, as
 * `country` (the place's) writes it.
 */
export function AddressText({ text, country }: { text: string; country?: string | undefined }) {
  return (
    <>
      {namesInBothScripts(text, [], country)
        .split(", ")
        .map((part, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are positional
          <Fragment key={i}>
            {i ? ", " : null}
            <bdi>{part}</bdi>
          </Fragment>
        ))}
    </>
  );
}
