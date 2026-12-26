import { publish } from "./publish.ts";

export interface LatLngLiteral {
  lat: number;
  lng: number;
}
export type LatLngLike = LatLng | LatLngLiteral;

/** Into [-180, 180), or 180 itself. */
export function wrapLng(lng: number): number {
  if (lng >= -180 && lng <= 180) return lng;
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}
const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));

/** `google.maps.LatLng` */
export class LatLngImpl {
  _init(lat: number | string | LatLngLike, lng?: number | string | boolean | null, raw?: boolean) {
    let la: number;
    let ln: number;
    let noWrap = raw;
    if (lat !== null && typeof lat === "object") {
      const other = toLatLng(lat);
      la = other ? other.lat() : Number.NaN;
      ln = other ? other.lng() : Number.NaN;
      noWrap = lng === true;
    } else {
      // sites pass what they read from an attribute or a form: "52.5" works as a number
      la = toNumber(lat);
      ln = toNumber(lng);
    }
    if (!noWrap) {
      la = clampLat(la);
      ln = wrapLng(ln);
    }
    // (its prototype is a position itself: `Mine.prototype = new google.maps.LatLng(0, 0)`)
    const inherits = Reflect.has(this, "_lat");
    // own functions, not fields: `JSON.stringify` and `{...latLng}` then behave as documented
    Object.defineProperty(this, "_lat", { value: la });
    Object.defineProperty(this, "_lng", { value: ln });
    // `const { lat, lng } = place.geometry.location; lat()`: they work without the object too
    // (but a class that extends this one, or a site's own `prototype.lat`, has the last word)
    const own = { writable: true, configurable: true };
    if (inherits || this.lat === LatLngImpl.prototype.lat)
      Object.defineProperty(this, "lat", { ...own, value: () => la });
    if (inherits || this.lng === LatLngImpl.prototype.lng)
      Object.defineProperty(this, "lng", { ...own, value: () => ln });
  }
  declare readonly _lat: number;
  declare readonly _lng: number;
  lat(): number {
    return this._lat;
  }
  lng(): number {
    return this._lng;
  }
  equals(other: LatLngLike | null | undefined): boolean {
    const o = toLatLng(other);
    if (!o) return false;
    return (
      Math.abs(o.lat() - this.lat()) <= 1e-9 && Math.abs(wrapLng(o.lng() - this.lng())) <= 1e-9
    );
  }
  toJSON(): LatLngLiteral {
    return { lat: this.lat(), lng: this.lng() };
  }
  toString(): string {
    return `(${this.lat()}, ${this.lng()})`;
  }
  toUrlValue(precision = 6): string {
    const round = (v: number) => Number(v.toFixed(precision));
    return `${round(this.lat())},${round(this.lng())}`;
  }
}
export const LatLng = publish(LatLngImpl, "LatLng");
export type LatLng = LatLngImpl;

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

/** A LatLng of what a site hands over, or undefined for what isn't a position. */
export function toLatLng(value: unknown): LatLng | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as { lat: unknown; lng: unknown };
  if (value instanceof LatLng)
    return Number.isFinite(value.lat() + value.lng()) ? value : undefined;
  const lat = typeof v.lat === "function" ? v.lat() : v.lat;
  const lng = typeof v.lng === "function" ? v.lng() : v.lng;
  const la = toNumber(lat);
  const ln = toNumber(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return undefined;
  return new LatLng(la, ln);
}

export interface LatLngBoundsLiteral {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** `google.maps.LatLngBounds`. Empty: south above north. West above east: over the date line. */
export class LatLngBoundsImpl {
  _init(sw?: LatLngLike | LatLngBoundsLiteral | LatLngBounds | null, ne?: LatLngLike | null) {
    let box = { south: 1, west: 180, north: -1, east: -180 };
    if (sw && isBoundsLiteral(sw)) box = { ...box, ...literalNumbers(sw) };
    else if (sw instanceof LatLngBounds) box = { ...box, ...sw._box };
    else {
      const a = toLatLng(sw);
      const b = toLatLng(ne) ?? a;
      if (a && b) {
        box = { south: a.lat(), west: a.lng(), north: b.lat(), east: b.lng() };
        // all the way round (−180 to 180), not nothing
        if (sw && ne && b.lng() - a.lng() >= 360) box = { ...box, west: -180, east: 180 };
      }
    }
    Object.defineProperty(this, "_box", { value: box, writable: true });
  }
  declare _box: LatLngBoundsLiteral;

  isEmpty(): boolean {
    const b = this._box;
    return b.south > b.north || (b.west === 180 && b.east === -180);
  }
  extend(point: LatLngLike): this {
    const p = toLatLng(point);
    if (!p) return this;
    const b = this._box;
    const lat = p.lat();
    const lng = p.lng();
    if (this.isEmpty()) {
      this._box = { south: lat, north: lat, west: lng, east: lng };
      return this;
    }
    const next = { ...b, south: Math.min(b.south, lat), north: Math.max(b.north, lat) };
    if (!containsLng(b, lng)) {
      // to the side that makes the box grow less
      if (lngDistance(lng, b.west) < lngDistance(b.east, lng)) next.west = lng;
      else next.east = lng;
    }
    this._box = next;
    return this;
  }
  union(other: LatLngBounds | LatLngBoundsLiteral): this {
    const o = toBounds(other);
    if (!o || o.isEmpty()) return this;
    this.extend(o.getSouthWest());
    this.extend(o.getNorthEast());
    if (o.toSpan().lng() > 180) this.extend(o.getCenter());
    return this;
  }
  contains(point: LatLngLike): boolean {
    const p = toLatLng(point);
    if (!p || this.isEmpty()) return false;
    const b = this._box;
    return p.lat() >= b.south && p.lat() <= b.north && containsLng(b, p.lng());
  }
  intersects(other: LatLngBounds | LatLngBoundsLiteral): boolean {
    const o = toBounds(other);
    if (!o || o.isEmpty() || this.isEmpty()) return false;
    const a = this._box;
    const b = o._box;
    if (a.south > b.north || b.south > a.north) return false;
    return containsLng(a, b.west) || containsLng(b, a.west);
  }
  equals(other: LatLngBounds | LatLngBoundsLiteral | null | undefined): boolean {
    const o = toBounds(other);
    if (!o) return false;
    if (this.isEmpty() || o.isEmpty()) return this.isEmpty() && o.isEmpty();
    const a = this._box;
    const b = o._box;
    return (["south", "west", "north", "east"] as const).every(
      (k) => Math.abs(a[k] - b[k]) <= 1e-9,
    );
  }
  getCenter(): LatLng {
    const b = this._box;
    const east = b.east < b.west ? b.east + 360 : b.east;
    return new LatLng((b.south + b.north) / 2, (b.west + east) / 2);
  }
  getSouthWest(): LatLng {
    return new LatLng(this._box.south, this._box.west, true);
  }
  getNorthEast(): LatLng {
    return new LatLng(this._box.north, this._box.east, true);
  }
  toSpan(): LatLng {
    const b = this._box;
    if (this.isEmpty()) return new LatLng(0, 0);
    return new LatLng(
      b.north - b.south,
      b.east < b.west ? b.east + 360 - b.west : b.east - b.west,
      true,
    );
  }
  toJSON(): LatLngBoundsLiteral {
    return { ...this._box };
  }
  toString(): string {
    return `(${this.getSouthWest()}, ${this.getNorthEast()})`;
  }
  toUrlValue(precision?: number): string {
    return `${this.getSouthWest().toUrlValue(precision)},${this.getNorthEast().toUrlValue(precision)}`;
  }
}
export const LatLngBounds = publish(LatLngBoundsImpl, "LatLngBounds");
export type LatLngBounds = LatLngBoundsImpl;

const isBoundsLiteral = (v: object): v is LatLngBoundsLiteral => "south" in v && "north" in v;
const literalNumbers = (b: LatLngBoundsLiteral): LatLngBoundsLiteral => ({
  south: Number(b.south),
  west: Number(b.west),
  north: Number(b.north),
  east: Number(b.east),
});
const containsLng = (b: LatLngBoundsLiteral, lng: number) =>
  b.west <= b.east ? lng >= b.west && lng <= b.east : lng >= b.west || lng <= b.east;
/** How far east one goes from `from` to `to`. */
const lngDistance = (from: number, to: number) => (((to - from) % 360) + 360) % 360;

export function toBounds(value: unknown): LatLngBounds | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (value instanceof LatLngBounds) return value;
  if (isBoundsLiteral(value)) return new LatLngBounds(value);
  return undefined;
}

/** `google.maps.Point` */
export class PointImpl {
  declare x: number;
  declare y: number;
  _init(x: number, y: number) {
    this.x = Number(x);
    this.y = Number(y);
  }
  equals(other: { x: number; y: number } | null): boolean {
    return !!other && other.x === this.x && other.y === this.y;
  }
  toString(): string {
    return `(${this.x}, ${this.y})`;
  }
}
export const Point = publish(PointImpl, "Point");
export type Point = PointImpl;

/** `google.maps.Size` */
export class SizeImpl {
  declare width: number;
  declare height: number;
  declare _units?: [string | undefined, string | undefined];
  _init(width: number, height: number, widthUnit?: string, heightUnit?: string) {
    this.width = Number(width);
    this.height = Number(height);
    Object.defineProperty(this, "_units", { value: [widthUnit, heightUnit] });
  }
  equals(other: { width: number; height: number } | null): boolean {
    return !!other && other.width === this.width && other.height === this.height;
  }
  toString(): string {
    return `(${this.width}, ${this.height})`;
  }
}
export const Size = publish(SizeImpl, "Size");
export type Size = SizeImpl;
