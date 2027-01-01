import coreUrl from "./core.wasm?url";
import { Module } from "./module.ts";
import planUrl from "./plan.wasm?url";

export type { Core } from "./module.ts";

const core = new Module(coreUrl);
/** Opening hours and other pure functions. */
export const loadCore = () => core.load();
/** Undefined until `loadCore` has finished. */
export const loadedCore = () => core.loaded;

const plan = new Module(planUrl);
/** Planning a trip: alternatives to a route. */
export const loadPlan = () => plan.load();
/** A trip is asked for: `loadPlan` follows with the answer. */
export const preparePlan = () => plan.prepare();
