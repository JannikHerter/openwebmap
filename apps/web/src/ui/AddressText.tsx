import { Fragment } from "react";

/**
 * "Europaplatz 1, 10557 Berlin, ألمانيا" with each part in its own direction: in Arabic the
 * Latin parts would otherwise run together and the comma before "ألمانيا" end up beside
 * "Europaplatz".
 */
export function AddressText({ text }: { text: string }) {
  return (
    <>
      {text.split(", ").map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts are positional
        <Fragment key={i}>
          {i ? ", " : null}
          <bdi>{part}</bdi>
        </Fragment>
      ))}
    </>
  );
}
