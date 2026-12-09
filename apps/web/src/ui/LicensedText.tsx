import { licenseParts } from "@openwebmap/shared/licenses";
import { Fragment } from "react";

/**
 * An attribution line with each licence name in it linked to the licence's text, as CC BY
 * and Datenlizenz Deutschland ask (`@openwebmap/shared/licenses`). Plain links the user
 * clicks: nothing is loaded from the licence's site. With `href` the rest of the line links
 * there (a photo's page at its source).
 */
export function LicensedText({ text, href }: { text: string; href?: string }) {
  return (
    <>
      {licenseParts(text).map((part, i) => (
        // the parts never change order for one text
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <Fragment key={i}>
          {typeof part === "object" ? (
            <a href={part.url} target="_blank" rel="license noopener noreferrer">
              {part.text}
            </a>
          ) : href && part ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {part}
            </a>
          ) : (
            part
          )}
        </Fragment>
      ))}
    </>
  );
}
