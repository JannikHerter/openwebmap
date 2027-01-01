import { useStored } from "../lib/storage.ts";
import type { CarFuel } from "./fuel.ts";
import {
  DEFAULT_ROUTE_OPTIONS,
  type EvPlug,
  type RouteOptions,
  type Vehicle,
} from "./travelOptions.ts";

/** A vehicle of the user's, kept on this device only. Match Android's OwnVehicle.kt. */
export interface OwnVehicle {
  id: string;
  name: string;
  kind: Vehicle;
  /** Cars only, as the fields up to the plugs. */
  fuel: CarFuel | "electric";
  rangeKm: number;
  /** Usable kWh and the fastest charging in kW; 0 = the driver doesn't know. */
  batteryKwh: number;
  maxKw: number;
  plugs: EvPlug[];
  /** Trucks only. */
  heightM: number;
  weightT: number;
}

export const useVehicles = () => useStored<OwnVehicle[]>("vehicles", []);

/** Any vehicle of that kind: nothing more is known about its battery. */
export function anyVehicle(vehicle: Vehicle): Partial<RouteOptions> {
  const { ownVehicle, evBatteryKwh, evMaxKw, evPlugs } = DEFAULT_ROUTE_OPTIONS;
  return { ownVehicle, vehicle, evBatteryKwh, evMaxKw, evPlugs };
}

/** What choosing a vehicle sets. The rest (avoid tolls, the charge now) belongs to the trip. */
export function vehicleOptions(v: OwnVehicle): Partial<RouteOptions> {
  const plain = { ...anyVehicle(v.kind), ownVehicle: v.id };
  if (v.kind === "truck") return { ...plain, truckHeightM: v.heightM, truckWeightT: v.weightT };
  if (v.kind !== "car") return plain;
  if (v.fuel !== "electric") return { ...plain, carFuel: v.fuel, evRangeKm: 0 };
  return {
    ...plain,
    evRangeKm: v.rangeKm,
    evBatteryKwh: v.batteryKwh,
    evMaxKw: v.maxKw,
    evPlugs: v.plugs,
  };
}

/**
 * Keep the vehicle chosen on this device, including its engine, range and size. It may
 * have changed since the trip in browser history. Without one in either, the trip's stay.
 */
export function withOwnVehicle(trip: RouteOptions, device: RouteOptions): RouteOptions {
  if (!trip.ownVehicle && !device.ownVehicle) return trip;
  const { ownVehicle, vehicle, carFuel, truckHeightM, truckWeightT } = device;
  const { evRangeKm, evBatteryKwh, evMaxKw, evPlugs } = device;
  return {
    ...trip,
    ...{ ownVehicle, vehicle, carFuel, truckHeightM, truckWeightT },
    ...{ evRangeKm, evBatteryKwh, evMaxKw, evPlugs },
  };
}

/** The chosen vehicle, unless the options are another's by now (a link's, or it was deleted). */
export function chosenVehicle(vehicles: OwnVehicle[], options: RouteOptions) {
  const own = vehicles.find((v) => v.id === options.ownVehicle);
  if (!own) return undefined;
  const same = Object.entries(vehicleOptions(own)).every(
    ([key, value]) => String(options[key as keyof RouteOptions]) === String(value),
  );
  return same ? own : undefined;
}

/** The chosen vehicle if it is electric: the list of charging stations can show those that fit. */
export function chosenElectric(vehicles: OwnVehicle[], options: RouteOptions) {
  const own = chosenVehicle(vehicles, options);
  return own?.kind === "car" && own.fuel === "electric" ? own : undefined;
}
