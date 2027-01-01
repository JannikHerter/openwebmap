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
/** Planning a trip: alternatives to a route, what a connection costs. */
export const loadPlan = () => plan.load();
/** Undefined until `loadPlan` has finished. */
export const loadedPlan = () => plan.loaded;
/** Directions may open soon: `loadPlan` follows with the first route. */
export const preparePlan = () => plan.prepare();
