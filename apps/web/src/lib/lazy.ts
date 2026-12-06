import { type ComponentType, lazy } from "react";

const RELOADED = "owm:reloaded-for-chunk";

/**
 * A component loaded on first use (its own bundle file), for views most visits never open.
 * After a deploy an open tab may ask for a file that no longer exists: reload once to get the
 * new page instead of showing a broken view.
 */
// biome-ignore lint/suspicious/noExplicitAny: React's own `lazy` takes any props
type AnyComponent = ComponentType<any>;

/** Every view's loader, in the dev build (main.tsx: the e2e tests load them all up front). */
const loaders: Array<() => Promise<unknown>> = [];
export const loadAllViews = () => Promise.all(loaders.map((load) => load()));

export function lazyNamed<M extends Record<K, AnyComponent>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
) {
  if (import.meta.env.DEV) loaders.push(load);
  return lazy<M[K]>(async () => {
    try {
      const module = await load();
      try {
        sessionStorage.removeItem(RELOADED);
      } catch {
        // storage blocked: nothing to forget
      }
      return { default: module[name] };
    } catch (err) {
      let reloaded = true;
      try {
        reloaded = sessionStorage.getItem(RELOADED) !== null;
        if (!reloaded) sessionStorage.setItem(RELOADED, "1");
      } catch {
        // storage blocked: don't risk a reload loop
      }
      if (!reloaded && navigator.onLine) window.location.reload();
      throw err;
    }
  });
}
