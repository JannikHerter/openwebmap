// Runs right after our script, in the runs of real projects: writes down what the page makes, in
// the form the recorder uses for the run "before" (window.__act), so that both can be compared.
(() => {
  const maps = window.google.maps;
  const instances = {};
  const unknown = {};
  /** Our own two on each map (watch, below) aren't the page's. */
  const OURS = new Set(["bounds_changed", "tilesloaded"]);
  const listenersOf = (o) => {
    // (a loop: old pages put a `find` of their own on every array)
    let symbol;
    for (const s of Object.getOwnPropertySymbols(o)) if (o[s]?.listeners instanceof Map) symbol = s;
    if (!symbol) return [];
    return [...o[symbol].listeners]
      .filter(
        ([name, list]) => list.length > (instances.Map?.includes(o) && OURS.has(name) ? 1 : 0),
      )
      .map(([name]) => name);
  };
  const counted = (Class, name) => {
    const add = (o) => {
      instances[name] ??= [];
      if (instances[name].includes(o)) return;
      instances[name].push(o);
      if (name === "Map") watch(o);
    };
    const proxy = new Proxy(Class, {
      construct(target, args, newTarget) {
        const o = Reflect.construct(target, args, newTarget === proxy ? target : newTarget);
        add(o);
        return o;
      },
      // an old subclass: Marker.apply(this, arguments)
      apply(target, self, args) {
        const result = Reflect.apply(target, self, args);
        if (self && typeof self === "object") add(self);
        return result;
      },
    });
    return proxy;
  };
  const wrap = (space, path) => {
    for (const [key, value] of Object.entries(space)) {
      if (typeof value === "function" && /^[A-Z]/.test(key))
        space[key] = counted(value, path + key);
      else if (value && Object.getPrototypeOf(value) === Object.prototype && /^[a-z]/.test(key))
        wrap(value, `${path}${key}.`);
    }
  };
  wrap(maps, "");
  const library = maps.importLibrary;
  maps.importLibrary = async (name) => {
    const found = await library(name);
    return Object.fromEntries(
      Object.entries(found).map(([k, v]) => [
        k,
        maps[k] && name !== "marker" ? maps[k] : (maps[name]?.[k] ?? v),
      ]),
    );
  };
  window.google.maps = new Proxy(maps, {
    get(target, key) {
      if (typeof key === "string" && !(key in target) && !/^(__|then$|toJSON$)/.test(key))
        unknown[key] = (unknown[key] ?? 0) + 1;
      return target[key];
    },
  });
  const place = (v) => (v && typeof v.lat === "function" ? v : v ? new maps.LatLng(v) : undefined);
  // which maps have drawn all they need since they last moved
  const drawn = new WeakSet();
  const watch = (map) => {
    maps.event.addListener(map, "bounds_changed", () => drawn.delete(map));
    maps.event.addListener(map, "tilesloaded", () => drawn.add(map));
  };
  window.__rec = { unknown };
  window.__act = {
    instances,
    counts: () => Object.fromEntries(Object.entries(instances).map(([k, v]) => [k, v.length])),
    listeners: () =>
      Object.entries(instances).flatMap(([k, v]) =>
        v.flatMap((o, i) => listenersOf(o).map((e) => [k, i, e])),
      ),
    fire(name, i, event) {
      const o = instances[name][i];
      const at =
        place(o.position ?? o.getPosition?.() ?? o.getCenter?.()) ??
        instances.Map?.[0]?.getCenter() ??
        new maps.LatLng(52.5, 13.4);
      const domEvent = new MouseEvent("click");
      maps.event.trigger(o, event, {
        latLng: at,
        domEvent,
        pixel: new maps.Point(10, 10),
        stop() {},
      });
    },
    state: (name, i) => {
      const o = instances[name][i];
      const at = place(o.getCenter?.() ?? o.getPosition?.() ?? o.position);
      return { zoom: o.getZoom?.(), at: at ? [at.lat(), at.lng()] : null, map: !!o.map };
    },
    /** Whether every map on the page that has a size and a place is drawn. */
    ready: () =>
      (instances.Map ?? []).every(
        (m) => drawn.has(m) || !m.getBounds() || !m.getDiv().isConnected || !m.getDiv().clientWidth,
      ),
    /** What a visitor sees. */
    shown: () =>
      [...document.querySelectorAll(".gm-style.owm-compat")].map((root) => {
        const box = root.getBoundingClientRect();
        const inside = (el) => {
          const b = el.getBoundingClientRect();
          return (
            b.width > 0 &&
            b.right > box.left &&
            b.left < box.right &&
            b.bottom > box.top &&
            b.top < box.bottom
          );
        };
        return {
          size: [Math.round(box.width), Math.round(box.height)],
          drawn: !!root.querySelector("canvas.maplibregl-canvas"),
          markers: [...root.querySelectorAll(".owm-markerLayer > *")].filter((el) =>
            [el, ...el.querySelectorAll("*")].some(inside),
          ).length,
          shapes: root.querySelectorAll(
            ".owm-overlayLayer svg path, .owm-overlayMouseTarget svg path",
          ).length,
          windows: [...root.querySelectorAll(".gm-style-iw")]
            .filter(inside)
            .map((w) => w.textContent.trim().slice(0, 120)),
        };
      }),
  };
})();
