/** Keep the wire format only. One Dutch viewport can be over 20,000 road geometries. */
export interface TrafficReply {
  text: string;
  until: number;
}

/**
 * The gateway's public max-age responses only. A fetch can itself come from the HTTP
 * cache, so its completion time is never the start of another lifetime. Use the earlier
 * deadline from Date and Age, charging transit time against the latter too.
 */
export function freshUntil(headers: Headers, started: number): number {
  const maxAge = /^(?:public,\s*)?max-age=(\d+)$/i.exec(headers.get("cache-control") ?? "");
  const date = Date.parse(headers.get("date") ?? "");
  const age = headers.get("age") ?? "0";
  if (!maxAge || !Number.isFinite(date) || date > Date.now() || !/^\d+$/.test(age)) return 0;
  return Math.min(date, started - Number(age) * 1000) + Math.min(Number(maxAge[1]), 300) * 1000;
}

export interface TrafficView {
  bbox: [number, number, number, number];
  band: number;
  zoom: number;
  at: number;
  shapesAt: number;
  flow?: { epoch: string; shapes: TrafficReply; speeds: TrafficReply; populated: boolean };
  events?: TrafficReply;
}

/** At most three grids and four million code units (8 MiB even with two-byte strings). */
export class RecentViews {
  private views: TrafficView[] = [];

  canPreview(current: TrafficView | undefined, deadline: number) {
    // A quick reversal must be able to put the current view back without another
    // request. Leave a non-reusable view in place until the debounce fires.
    if (current?.flow && deadline >= expires(current)) return false;
    return this.views.some((v) => v !== current && deadline < expires(v));
  }

  clear() {
    this.views = [];
  }

  add(view: TrafficView) {
    if (!view.flow) return;
    let remaining = 4 * 1024 * 1024;
    this.views = [view, ...this.views]
      .filter((v) => {
        if (!v.flow || view.at >= expires(v) || v.flow.epoch !== view.flow?.epoch) return false;
        if (v !== view && matches(v, view.bbox, view.zoom)) return false;
        remaining -=
          v.flow.shapes.text.length + v.flow.speeds.text.length + (v.events?.text.length ?? 0);
        return remaining >= 0;
      })
      .slice(0, 3);
  }

  find(bbox: TrafficView["bbox"], zoom: number, now: number, margin = 0) {
    return this.views.find(
      (v) => matches(v, bbox, zoom) && v.at <= now && now + margin < expires(v),
    );
  }
}

// Exact requests only. Even within a zoom band, an adjacent grid can have different roads.
function matches(view: TrafficView, bbox: TrafficView["bbox"], zoom: number) {
  return Math.floor(view.zoom) === Math.floor(zoom) && view.bbox.every((n, i) => n === bbox[i]);
}

function expires(v: TrafficView) {
  return Math.min(
    v.flow?.shapes.until ?? 0,
    v.flow?.speeds.until ?? 0,
    v.events?.until ?? Infinity,
  );
}
