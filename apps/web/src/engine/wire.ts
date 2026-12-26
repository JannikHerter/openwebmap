/**
 * How requests and answers of the Rust code are written: values one after the other,
 * little-endian, texts and lists with their length in front. The same few lines are in
 * engine/crates/owm-core/src/wire.rs and the Android app's core/engine/Core.kt.
 */

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export class Writer {
  private view = new DataView(new ArrayBuffer(1024));
  private length = 0;

  /** Room for so many more bytes: where they start. May replace `view`: call it before using that. */
  private take(count: number): number {
    const at = this.length;
    this.length += count;
    if (this.length > this.view.byteLength) {
      const larger = new Uint8Array(this.length * 2);
      larger.set(new Uint8Array(this.view.buffer));
      this.view = new DataView(larger.buffer);
    }
    return at;
  }

  u8(value: number) {
    const at = this.take(1);
    this.view.setUint8(at, value);
  }

  i32(value: number) {
    const at = this.take(4);
    this.view.setInt32(at, value, true);
  }

  f64(value: number) {
    const at = this.take(8);
    this.view.setFloat64(at, value, true);
  }

  text(value: string) {
    const bytes = utf8.encode(value);
    this.i32(bytes.length);
    const at = this.take(bytes.length);
    new Uint8Array(this.view.buffer).set(bytes, at);
  }

  point([lon, lat]: [number, number]) {
    this.f64(lon);
    this.f64(lat);
  }

  list<T>(items: T[], write: (item: T) => void) {
    this.i32(items.length);
    for (const item of items) write(item);
  }

  bytes(): Uint8Array {
    return new Uint8Array(this.view.buffer, 0, this.length);
  }
}

export class Reader {
  private readonly view: DataView;
  private at = 0;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  u8(): number {
    return this.view.getUint8(this.at++);
  }

  i32(): number {
    this.at += 4;
    return this.view.getInt32(this.at - 4, true);
  }

  f64(): number {
    this.at += 8;
    return this.view.getFloat64(this.at - 8, true);
  }

  text(): string {
    const length = this.i32();
    this.at += length;
    const { buffer, byteOffset } = this.view;
    return fromUtf8.decode(new Uint8Array(buffer, byteOffset + this.at - length, length));
  }

  list<T>(read: () => T): T[] {
    return Array.from({ length: this.i32() }, read);
  }
}
