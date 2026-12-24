import { event, type MapsEventListener } from "./event.ts";
import { publish } from "./publish.ts";
import { type Mvc, stateOf } from "./state.ts";

const cap = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);

// biome-ignore lint/suspicious/noExplicitAny: a site's object may have any member
type Loose = Record<string, any>;

/** What changes with `key`: our own drawing, the site's `<key>_changed`, listeners, bindings. */
function changed(self: MVCObjectImpl & Loose, key: string) {
  self._changed?.(key);
  const own = self[`${key}_changed`];
  if (typeof own === "function") own.call(self);
  else self.changed(key);
  event.trigger(self, `${key.toLowerCase()}_changed`);
  for (const dependent of [...(stateOf(self).dependents.get(key) ?? [])]) {
    const object = dependent.object as MVCObjectImpl & Loose;
    // (the plain property too: many sites read `marker.position` directly)
    object[dependent.key] = self.get(key);
    changed(object, dependent.key);
  }
}

/**
 * `google.maps.MVCObject`: named values with change events, and bindings between objects. Values
 * are plain properties of the object, as sites count on: `marker.position`, or a field of their
 * own handed over with the options (`new Marker({ …, shopId: 7 })`, then `marker.shopId`).
 */
export class MVCObjectImpl {
  _init(..._args: unknown[]) {}

  /** For our own classes: a value changed. */
  _changed(_key: string) {}

  addListener(name: string, handler: (...args: never[]) => unknown): MapsEventListener {
    return event.addListener(this, name, handler);
  }

  // biome-ignore lint/suspicious/noExplicitAny: the API's own type
  get(key: string): any {
    const binding = stateOf(this).bindings.get(key);
    if (!binding) return (this as Loose)[key];
    const { target } = binding;
    const getter = (target as Loose)[`get${cap(binding.key)}`];
    return typeof getter === "function" ? getter.call(target) : target.get(binding.key);
  }

  set(key: string, value: unknown) {
    const binding = stateOf(this).bindings.get(key);
    if (binding) {
      const { target } = binding;
      const setter = (target as Loose)[`set${cap(binding.key)}`];
      if (typeof setter === "function") setter.call(target, value);
      else target.set(binding.key, value);
      return;
    }
    (this as Loose)[key] = value;
    changed(this, key);
  }

  setValues(values?: object | null) {
    if (!values) return;
    for (const key of Object.keys(values)) {
      const value = (values as Loose)[key];
      const setter = (this as Loose)[`set${cap(key)}`];
      if (typeof setter === "function") setter.call(this, value);
      else this.set(key, value);
    }
  }

  notify(key: string) {
    changed(this, key);
  }

  changed(_key: string) {}

  bindTo(key: string, target: Mvc | null, targetKey?: string | null, noNotify?: boolean) {
    this.unbind(key);
    if (!target) return;
    const theirs = targetKey || key;
    const entry = { object: this as unknown as Mvc, key };
    const dependents = stateOf(target).dependents;
    let set = dependents.get(theirs);
    if (!set) {
      set = new Set();
      dependents.set(theirs, set);
    }
    set.add(entry);
    stateOf(this).bindings.set(key, { target, key: theirs });
    (this as Loose)[key] = this.get(key);
    if (!noNotify) changed(this, key);
  }

  unbind(key: string) {
    const state = stateOf(this);
    const binding = state.bindings.get(key);
    if (!binding) return;
    const value = this.get(key);
    state.bindings.delete(key);
    const set = stateOf(binding.target).dependents.get(binding.key);
    for (const d of set ?? []) if ((d.object as unknown) === this && d.key === key) set?.delete(d);
    (this as Loose)[key] = value;
  }

  unbindAll() {
    for (const key of [...stateOf(this).bindings.keys()]) this.unbind(key);
  }
}
export const MVCObject = publish(MVCObjectImpl, "MVCObject");
export type MVCObject = MVCObjectImpl;

/** `google.maps.MVCArray` */
export class MVCArrayImpl<T = unknown> extends MVCObjectImpl {
  override _init(array?: T[]) {
    stateOf(this).array = array ?? [];
    this.set("length", (array ?? []).length);
  }
  /** (Also for an array whose constructor never ran, see `publish`.) */
  _array(): T[] {
    const state = stateOf(this);
    state.array ??= [];
    return state.array as T[];
  }
  getArray(): T[] {
    return this._array();
  }
  getAt(i: number): T {
    return this._array()[i] as T;
  }
  getLength(): number {
    return this._array().length;
  }
  forEach(callback: (value: T, index: number) => void) {
    // the live array, like the sites' own loops: one that removes while it walks sees the change
    const array = this._array();
    for (let i = 0; i < array.length; i++) callback(array[i] as T, i);
  }
  insertAt(i: number, value: T) {
    this._array().splice(i, 0, value);
    this.set("length", this._array().length);
    event.trigger(this, "insert_at", i);
  }
  setAt(i: number, value: T) {
    const array = this._array();
    const previous = array[i];
    if (i >= array.length) {
      array[i] = value;
      this.set("length", array.length);
      event.trigger(this, "insert_at", i);
      return;
    }
    array[i] = value;
    event.trigger(this, "set_at", i, previous);
  }
  removeAt(i: number): T {
    const [previous] = this._array().splice(i, 1);
    this.set("length", this._array().length);
    event.trigger(this, "remove_at", i, previous);
    return previous as T;
  }
  push(value: T): number {
    this.insertAt(this._array().length, value);
    return this._array().length;
  }
  pop(): T {
    return this.removeAt(this._array().length - 1);
  }
  clear() {
    while (this._array().length) this.pop();
  }
}
export const MVCArray = publish(MVCArrayImpl, "MVCArray", MVCObject) as unknown as {
  new <T>(array?: T[]): MVCArrayImpl<T>;
  prototype: MVCArrayImpl;
};
export type MVCArray<T = unknown> = MVCArrayImpl<T>;

/** An array or an MVCArray, as an MVCArray that keeps the site's own object. */
export function toMvcArray<T>(value: MVCArray<T> | T[] | null | undefined): MVCArray<T> {
  if (value && typeof (value as MVCArray<T>).getArray === "function") return value as MVCArray<T>;
  return new MVCArray<T>(Array.isArray(value) ? [...value] : []);
}
