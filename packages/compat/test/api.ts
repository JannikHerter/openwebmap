import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The documented API, read from its public types (`@types/google.maps`, MIT). */
export interface ApiClass {
  /** e.g. `marker.PinElement` */
  name: string;
  parent?: string;
  methods: string[];
  statics: string[];
}
export interface ApiEnum {
  name: string;
  values: Record<string, string | number>;
}

/** The file is generated, always laid out the same: read line by line, no compiler needed. */
export function readApi(): { classes: ApiClass[]; enums: ApiEnum[]; functions: string[] } {
  const file = join(import.meta.dirname, "../node_modules/@types/google.maps/index.d.ts");
  const classes: ApiClass[] = [];
  const enums: ApiEnum[] = [];
  const functions: string[] = [];
  let space = "";
  let inClass: ApiClass | undefined;
  let inEnum: ApiEnum | undefined;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const namespace = /^declare namespace google\.maps(?:\.([\w.]+))? \{/.exec(line);
    if (namespace) space = namespace[1] ? `${namespace[1]}.` : "";
    const type = /^ {2}export (?:abstract )?class (\w+)(?:<\w+.*?>)?(?: extends ([\w.]+))?/.exec(
      line,
    );
    if (type) {
      const parent = type[2]?.replace("google.maps.", "");
      inClass = { name: space + type[1], methods: [], statics: [], ...(parent ? { parent } : {}) };
      classes.push(inClass);
    }
    const list = /^ {2}export enum (\w+)/.exec(line);
    if (list) {
      inEnum = { name: space + list[1], values: {} };
      enums.push(inEnum);
    }
    const fn = /^ {2}export (?:function|const|let|var) (\w+)/.exec(line);
    if (fn) functions.push(space + fn[1]);
    if (line === "  }") {
      inClass = undefined;
      inEnum = undefined;
    }
    const value = /^ {4}(\w+) = (.+?),?$/.exec(line);
    if (inEnum && value)
      inEnum.values[value[1] as string] = /^'/.test(value[2] as string)
        ? (value[2] as string).slice(1, -1)
        : Number(value[2]);
    const method = /^ {4}(static )?(\w+)(?:<.*?>)?\(/.exec(line);
    if (inClass && method && method[2] !== "constructor")
      (method[1] ? inClass.statics : inClass.methods).push(method[2] as string);
  }
  return { classes, enums, functions };
}
