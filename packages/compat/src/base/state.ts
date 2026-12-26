/**
 * What the layer keeps about an object of the site: its own property (never one found on the
 * prototype, see `publish`), not enumerable, created on first use.
 */
const STATE = Symbol("owm");

export interface Binding {
  target: Mvc;
  key: string;
}

export interface Listener {
  instance: object;
  name: string;
  handler: (...args: unknown[]) => unknown;
  remove(): void;
}

export interface State {
  bindings: Map<string, Binding>;
  /** Objects bound to this one: our key → who to tell. */
  dependents: Map<string, Set<{ object: Mvc; key: string }>>;
  listeners: Map<string, Listener[]>;
  /** Whatever a class keeps for itself. */
  [key: string]: unknown;
}

/** What `bindTo` needs of its target. */
export interface Mvc {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

const outside = new WeakMap<object, State>();

const fresh = (): State => ({
  bindings: new Map(),
  dependents: new Map(),
  listeners: new Map(),
});

export function stateOf(object: object): State {
  const holder = object as Record<symbol, State>;
  if (Object.hasOwn(holder, STATE)) return holder[STATE] as State;
  const existing = outside.get(object);
  if (existing) return existing;
  const state = fresh();
  // the DOM's objects, windows and frozen objects are somebody else's: nothing is written on them
  if (Object.isExtensible(object) && !("addEventListener" in object))
    Object.defineProperty(holder, STATE, { value: state });
  else outside.set(object, state);
  return state;
}

/** Whether anything was ever kept for this object (asking doesn't create it). */
export const hasState = (object: object): boolean =>
  Object.hasOwn(object, STATE) || outside.has(object);
