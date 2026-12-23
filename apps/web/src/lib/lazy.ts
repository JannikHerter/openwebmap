import { type ComponentProps, type ComponentType, createElement, useEffect, useState } from "react";

const RELOADED = "owm:reloaded-for-chunk";

// biome-ignore lint/suspicious/noExplicitAny: any component's props
type AnyComponent = ComponentType<any>;

/** Every view's loader, in the dev build (main.tsx: the e2e tests load them all up front). */
const loaders: Array<() => Promise<unknown>> = [];
export async function loadAllViews(): Promise<void> {
  // a view that loads can bring loaders of its own (the street photo viewer's sphere)
  for (let done = 0; done < loaders.length; ) {
    const next = loaders.slice(done);
    done = loaders.length;
    await Promise.all(next.map((load) => load()));
  }
}

/** A lazily loaded view that can be fetched ahead of its first use. */
export type LazyView<C extends AnyComponent> = ((
  props: ComponentProps<C>,
) => ReturnType<typeof createElement> | null) & {
  /** Fetch the code in advance on likely intent, sharing a pending import with first use. */
  preload: () => Promise<void>;
};

/** An old tab may ask for a file removed by a deploy. Try the new page once. */
function reloadForChunk() {
  let reloaded = true;
  try {
    reloaded = sessionStorage.getItem(RELOADED) !== null;
    if (!reloaded) sessionStorage.setItem(RELOADED, "1");
  } catch {
    // storage blocked: don't risk a reload loop
  }
  if (!reloaded && navigator.onLine) window.location.reload();
}

/**
 * Vite asks for a view's stylesheet once per page: after a failure (the connection dropped
 * during a preload) its next attempt loads the view without it. So ask for those again here.
 */
const failedStyles = new Set<HTMLLinkElement>();
let retrying: Promise<unknown> = Promise.resolve();
if (typeof window !== "undefined") {
  const onError = ({ target }: Event) => {
    if (target instanceof HTMLLinkElement && target.rel === "stylesheet") failedStyles.add(target);
  };
  // a file's error doesn't bubble up to the window, it can only be captured there
  window.addEventListener("error", onError, true);
}
function retryStyles(): Promise<unknown> {
  const retries = [...failedStyles].map(
    (link) =>
      new Promise((settled) => {
        const again = link.cloneNode() as HTMLLinkElement;
        again.onload = settled;
        again.onerror = settled;
        link.replaceWith(again);
      }),
  );
  failedStyles.clear();
  retrying = Promise.all([retrying, ...retries]);
  return retrying;
}

/**
 * Load a view on first use and render it as soon as its module arrives. These views all
 * have an empty fallback. React 19's Suspense can hold that empty panel for 300 ms even
 * with the module already in the browser cache.
 */
export function lazyNamed<M extends Record<K, AnyComponent>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): LazyView<M[K]> {
  if (import.meta.env.DEV) loaders.push(load);
  let loaded: M[K] | undefined;
  let loading: Promise<M[K]> | undefined;
  const prepare = (): Promise<M[K]> => {
    loading ??= retryStyles()
      .then(load)
      .then((module) => {
        loaded = module[name];
        return loaded;
      })
      .catch((error: unknown) => {
        loading = undefined;
        throw error;
      });
    return loading;
  };
  type State = { component: M[K] } | { error: unknown } | null;
  // biome-ignore lint/correctness/noComponentHookFactories: called once per view, at module level
  const View = (props: ComponentProps<M[K]>) => {
    const [state, setState] = useState<State>(() => (loaded ? { component: loaded } : null));
    useEffect(() => {
      if (state) return;
      let active = true;
      prepare().then(
        (component) => {
          if (!active) return;
          try {
            sessionStorage.removeItem(RELOADED);
          } catch {
            // storage blocked: nothing to forget
          }
          setState({ component });
        },
        (error: unknown) => {
          if (!active) return;
          reloadForChunk();
          setState({ error });
        },
      );
      return () => {
        active = false;
      };
    }, [state]);
    if (!state) return null;
    if ("error" in state) throw state.error;
    return createElement(state.component, props);
  };
  View.preload = async () => {
    if (loaded) return;
    try {
      await prepare();
    } catch {
      // offline or a new deploy: the first render tries again (and reloads if it must)
    }
  };
  return View;
}
