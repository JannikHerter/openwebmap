import { DEFAULT_ROUTE_OPTIONS, type RouteOptions, type Vehicle } from "./valhalla.ts";

// Links and history need these at startup. The saved vehicles and plug matching load with the panels.

/** Any vehicle of that kind: nothing more is known about its battery. */
export function anyVehicle(vehicle: Vehicle): Partial<RouteOptions> {
  const { ownVehicle, evBatteryKwh, evMaxKw, evPlugs } = DEFAULT_ROUTE_OPTIONS;
  return { ownVehicle, vehicle, evBatteryKwh, evMaxKw, evPlugs };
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
