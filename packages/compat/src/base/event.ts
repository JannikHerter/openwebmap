import { tell } from "./env.ts";
import { type Listener, stateOf } from "./state.ts";

type Handler = (...args: never[]) => unknown;

export interface MapsEventListener {
  remove(): void;
}

/** `addDomListener(window, "load", initMap())`, a common slip: called right there, nothing to call later. */
const callable = (handler: unknown): Handler =>
  typeof handler === "function" ? (handler as Handler) : () => {};

function add(instance: object, name: string, given: Handler, once: boolean): MapsEventListener {
  const handler = callable(given);
  if (instance === null || instance === undefined) {
    // a page that listens on a map it hasn't made yet: the rest of its code goes on
    tell(`addListener("${name}"): the object to listen on is missing`);
    return { remove() {} };
  }
  const listeners = stateOf(instance).listeners;
  const listener: Listener = {
    instance,
    name,
    handler: once
      ? function (this: unknown, ...args) {
          listener.remove();
          return (handler as (...a: unknown[]) => unknown).apply(this, args);
        }
      : (handler as (...a: unknown[]) => unknown),
    remove() {
      const list = listeners.get(name);
      const at = list?.indexOf(listener) ?? -1;
      if (at < 0) return;
      // a new list: a trigger that is running goes on with the one it started with
      const next = list?.filter((l) => l !== listener) ?? [];
      if (next.length) listeners.set(name, next);
      else listeners.delete(name);
      onListeners(instance, name);
    },
  };
  listeners.set(name, [...(listeners.get(name) ?? []), listener]);
  onListeners(instance, name);
  return listener;
}

/** Tells one of our objects that its listeners changed (a marker with a click listener is a button). */
function onListeners(instance: object, name: string) {
  (instance as { _listened?: (name: string) => void })._listened?.(name);
}

const domListeners = new WeakMap<object, Array<{ name: string; remove(): void }>>();

function addDom(
  instance: EventTarget,
  name: string,
  given: Handler,
  capture: boolean,
  once: boolean,
): MapsEventListener {
  const handler = callable(given);
  const listener = (e: Event) => {
    if (once) entry.remove();
    return (handler as unknown as (e: Event) => unknown).call(instance, e);
  };
  const entry = {
    name,
    remove() {
      instance.removeEventListener(name, listener, capture);
      const list = domListeners.get(instance);
      if (list) list.splice(0, list.length, ...list.filter((l) => l !== entry));
    },
  };
  instance.addEventListener(name, listener, capture);
  const list = domListeners.get(instance) ?? [];
  list.push(entry);
  domListeners.set(instance, list);
  return entry;
}

const isDom = (x: unknown): x is EventTarget =>
  !!x &&
  typeof (x as EventTarget).addEventListener === "function" &&
  typeof (x as EventTarget).dispatchEvent === "function";

/** `google.maps.event` */
export const event = {
  addListener: (instance: object, name: string, handler: Handler) =>
    add(instance, name, handler, false),

  addListenerOnce: (instance: object, name: string, handler: Handler) =>
    add(instance, name, handler, true),

  addDomListener: (instance: EventTarget, name: string, handler: Handler, capture = false) =>
    isDom(instance)
      ? addDom(instance, name, handler, !!capture, false)
      : add(instance, name, handler, false),

  addDomListenerOnce: (instance: EventTarget, name: string, handler: Handler, capture = false) =>
    isDom(instance)
      ? addDom(instance, name, handler, !!capture, true)
      : add(instance, name, handler, true),

  removeListener(listener: MapsEventListener | null | undefined) {
    listener?.remove();
  },

  clearListeners(instance: object, name: string) {
    const state = stateOf(instance);
    for (const l of state.listeners.get(name) ?? []) l.remove();
    for (const l of [...(domListeners.get(instance) ?? [])]) if (l.name === name) l.remove();
  },

  clearInstanceListeners(instance: object) {
    const state = stateOf(instance);
    for (const list of [...state.listeners.values()]) for (const l of list) l.remove();
    for (const l of [...(domListeners.get(instance) ?? [])]) l.remove();
  },

  hasListeners(instance: object, name: string): boolean {
    return (
      stateOf(instance).listeners.has(name) ||
      !!domListeners.get(instance)?.some((l) => l.name === name)
    );
  },

  trigger(instance: object, name: string, ...args: unknown[]) {
    if (instance === null || instance === undefined) return;
    // what a site may ask of our own objects this way ("resize" of a map)
    (instance as { _triggered?: (name: string) => void })._triggered?.(name);
    for (const l of stateOf(instance).listeners.get(name) ?? []) {
      try {
        l.handler.apply(instance, args);
      } catch (error) {
        // one listener's mistake must not keep the others, or our own code, from going on
        reportAsync(error);
      }
    }
    // (our own elements hear a click from the browser already, and pass it on through here)
    if (
      isDom(instance) &&
      !("_listened" in instance) &&
      domListeners.get(instance)?.some((l) => l.name === name)
    )
      instance.dispatchEvent(new Event(name));
  },
};

/** An error of the site's code: reported like any uncaught one, without stopping ours. */
export function reportAsync(error: unknown) {
  if (typeof reportError === "function") reportError(error);
  else
    setTimeout(() => {
      throw error;
    });
}
