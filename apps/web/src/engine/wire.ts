/**
 * How requests and answers of the Rust code are written: values one after the other,
 * little-endian, texts and lists with their length in front. The same few lines are in
 * engine/crates/owm-core/src/wire.rs and the Android app's core/engine/Wire.kt.
 */

const utf8 = new TextEncoder();

export class Writer {
  private view = new DataView(new ArrayBuffer(1024));
  private length = 0;

  /** Room for so many more bytes: where they start. */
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
    this.view.setUint8(this.take(1), value);
  }

  i32(value: number) {
    this.view.setInt32(this.take(4), value, true);
  }

  f64(value: number) {
    this.view.setFloat64(this.take(8), value, true);
  }

  text(value: string) {
    const bytes = utf8.encode(value);
    this.i32(bytes.length);
    const at = this.take(bytes.length);
    new Uint8Array(this.view.buffer).set(bytes, at);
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

  list<T>(read: () => T): T[] {
    return Array.from({ length: this.i32() }, read);
  }
}
