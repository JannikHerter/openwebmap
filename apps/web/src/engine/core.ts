import coreUrl from "./core.wasm?url";
import { Module } from "./module.ts";
import navUrl from "./nav.wasm?url";
import planUrl from "./plan.wasm?url";

export type { Core, Kept } from "./module.ts";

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

const nav = new Module(navUrl);
/** A trip being driven. */
export const loadNav = () => nav.load();
/** Undefined until `loadNav` has finished. */
export const loadedNav = () => nav.loaded;
