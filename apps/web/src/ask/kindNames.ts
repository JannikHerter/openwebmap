import { useEffect, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { language } from "../lib/i18n.ts";
import { kindLabel } from "../place/osmLabels.ts";

// Questions find kinds of places the rest of the app has no name for ("shop=florist"). The
// service has them, about 9 kB a language: asked for once a question is open.

let names: Record<string, string> | undefined;
let asking: Promise<void> | undefined;

/** Draws the caller again once the names are there. Without them the kind stays unnamed. */
export function useKindNames(): void {
  const [, setKnown] = useState(!!names);
  useEffect(() => {
    if (names) return;
    let active = true;
    asking ??= fetch(`/api/ask/v1/kinds/${language}`, { signal: withTimeout() })
      .then(async (res) => {
        if (res.ok) names = (await res.json()) as Record<string, string>;
      })
      .catch(() => undefined)
      .then(() => {
        asking = undefined;
      });
    void asking.then(() => {
      if (active) setKnown(!!names);
    });
    return () => {
      active = false;
    };
  }, []);
}

/** "shop=florist" → "Florist" */
export const kindName = (kind: string): string | undefined => kindLabel(kind, names);
