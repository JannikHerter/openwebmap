import { env, tell } from "./base/env.ts";
import { reportAsync } from "./base/event.ts";
import { type CreateEngine, provideEngine } from "./map/engine.ts";
import { importLibrary, maps } from "./namespace.ts";

/** The engine's file, named by the build (scripts/build.ts). */
declare const __ENGINE__: string;

/** A callback's name may be a path: `callback=app.initMap`. */
function find(path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((o, key) => (o as Record<string, unknown> | undefined)?.[key], window);
}

function start() {
  const script = document.currentScript as HTMLScriptElement | null;
  const url = script?.src ? new URL(script.src) : undefined;
  const params = url?.searchParams ?? new URLSearchParams();
  if (url) {
    env.origin = url.origin;
    env.assets = new URL("./", url).href;
  }
  env.language = params.get("language") || navigator.language || "en";
  env.region = params.get("region") ?? "";
  provideEngine(async () => {
    const file = new URL(__ENGINE__, env.assets).href;
    const module = (await import(/* @vite-ignore */ file)) as { createEngine: CreateEngine };
    return module.createEngine;
  });

  const w = window as unknown as { google?: { maps?: { Map?: unknown } } };
  w.google ??= {};
  // A page may include the script twice, or still have the other one: the first stays, whole.
  // (A loader may have put its own `importLibrary` there to fetch this script: ours takes over.)
  if (w.google.maps?.Map) tell("google.maps is there already: this script changes nothing");
  else w.google.maps = Object.assign(w.google.maps ?? {}, maps, { importLibrary });

  const callback = params.get("callback");
  if (!callback) return;
  const run = () => {
    const fn = find(callback);
    if (typeof fn === "function") {
      try {
        fn();
      } catch (error) {
        reportAsync(error);
      }
    } else reportAsync(new Error(`InvalidValueError: ${callback} is not a function`));
  };
  // like the API: after this script, never in the middle of it
  setTimeout(run);
}

start();
