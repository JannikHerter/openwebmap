/**
 * Turns one of our classes into a constructor that behaves like the ones existing sites were
 * written against, some of them fifteen years ago. A JavaScript `class` isn't enough:
 *
 * - `google.maps.Marker.apply(this, arguments)` in an old subclass: a `class` can't be called
 *   without `new`.
 * - `Sub.prototype = new google.maps.OverlayView()` and then `new Sub()`: our constructor never
 *   runs for the instance, so methods must not count on it (state.ts creates state on first use).
 * - `for (const k in google.maps.OverlayView.prototype) Sub.prototype[k] = …`: the methods have
 *   to be enumerable, and must work on an object that isn't an instance of ours.
 * - `class Sub extends google.maps.OverlayView`: works with a plain function as well.
 *
 * So our classes have no constructor and no fields. What a constructor would do is in `_init`,
 * and the published function runs it on whatever `this` it gets.
 */

// biome-ignore lint/suspicious/noExplicitAny: the arguments are the class's own `_init`'s
type Init = { _init(...args: any[]): void };

export interface Published<T extends Init> {
  new (...args: Parameters<T["_init"]>): T;
  readonly prototype: T;
}

/** The class behind each published constructor. */
const behind = new WeakMap<object, object>();

export function publish<T extends Init, S extends object = object>(
  impl: { prototype: T },
  name: string,
  // biome-ignore lint/suspicious/noExplicitAny: any published class
  parent?: Published<any>,
  statics?: S,
): Published<T> & S {
  const published = function (this: T, ...args: unknown[]) {
    impl.prototype._init.apply(this, args);
  };
  const proto = Object.create(parent ? parent.prototype : Object.prototype) as Record<
    string,
    unknown
  >;
  // its own methods, and those of classes between it and the parent that aren't published
  const until = parent ? behind.get(parent) : Object.prototype;
  const chain: object[] = [];
  for (
    let p: object | null = impl.prototype;
    p && p !== until && p !== Object.prototype;
    p = Object.getPrototypeOf(p)
  )
    chain.unshift(p);
  for (const level of chain)
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(level)))
      if (key !== "constructor")
        Object.defineProperty(proto, key, { ...descriptor, enumerable: true });
  Object.defineProperty(proto, "constructor", {
    value: published,
    writable: true,
    configurable: true,
  });
  published.prototype = proto;
  behind.set(published, impl.prototype);
  Object.defineProperty(published, "name", { value: name });
  return Object.assign(published, statics) as unknown as Published<T> & S;
}
