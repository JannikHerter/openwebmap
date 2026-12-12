/** The part of jsfive (an HDF5 reader in plain JS, no types of its own) the radar uses. */
declare module "jsfive" {
  export interface Dataset {
    shape: number[];
    dtype: string;
    value: ArrayLike<number>;
    attrs: Record<string, unknown>;
  }
  export interface Group {
    keys: string[];
    attrs: Record<string, unknown>;
    get(path: string): Dataset | Group | undefined;
  }
  export class File implements Group {
    constructor(buffer: ArrayBuffer, filename?: string);
    keys: string[];
    attrs: Record<string, unknown>;
    get(path: string): Dataset | Group | undefined;
  }
}
