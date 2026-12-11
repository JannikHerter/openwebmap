import { type ComponentProps, type ComponentType, createElement, lazy, useState } from "react";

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

/** A lazily loaded view that can be fetched ahead of its first use. */
export type LazyView<C extends AnyComponent> = ((
  props: ComponentProps<C>,
) => ReturnType<typeof createElement>) & {
  /** Fetches the view's code now, so its first render doesn't wait (or suspend). */
  preload: () => Promise<void>;
};

export function lazyNamed<M extends Record<K, AnyComponent>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): LazyView<M[K]> {
  if (import.meta.env.DEV) loaders.push(load);
  // Once the code is here the view renders directly. React's `lazy` suspends on its first
  // render even then, and React 19 holds a revealed Suspense boundary back for 300 ms.
  let loaded: M[K] | undefined;
  const Lazy = lazy<M[K]>(async () => {
    try {
      const module = await load();
      loaded = module[name];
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
  // Each instance keeps the type it started with: switching from `Lazy` to `loaded` would
  // remount it (React may commit `Lazy` without calling `View` again once it resolves).
  // biome-ignore lint/correctness/noComponentHookFactories: called once per view, at module level
  const View = (props: ComponentProps<M[K]>) => {
    const [type] = useState(() => loaded ?? Lazy);
    return createElement(type, props);
  };
  View.preload = async () => {
    if (loaded) return;
    try {
      loaded = (await load())[name];
    } catch {
      // offline or a new deploy: the first render tries again (and reloads if it must)
    }
  };
  return View;
}
