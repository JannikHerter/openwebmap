package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import java.util.Locale

/*
 * The user's own vehicles, on this device only: a port of the web app's directions/vehicles.ts.
 */

enum class EvPlug {
    CCS, TYPE2, CHADEMO;

    /** As the charging service calls it. */
    val id: String get() = name.lowercase(Locale.ROOT)

    val filter: ChargerFilter
        get() = when (this) {
            CCS -> ChargerFilter.CCS
            TYPE2 -> ChargerFilter.TYPE2
            CHADEMO -> ChargerFilter.CHADEMO
        }
}

@Serializable
data class OwnVehicle(
    val id: String,
    val name: String = "",
    val kind: Vehicle = Vehicle.CAR,
    /** Cars only, as the fields up to the plugs. Null: electric. */
    val fuel: CarFuel? = CarFuel.PETROL,
    val rangeKm: Int = 0,
    /** Usable kWh and the fastest charging in kW; 0 = the driver doesn't know. */
    val batteryKwh: Double = 0.0,
    val maxKw: Double = 0.0,
    val plugs: Set<EvPlug> = setOf(EvPlug.CCS),
    /** Trucks only. */
    val heightM: Double = 4.0,
    val weightT: Double = 18.0,
) {
    val electric: Boolean get() = kind == Vehicle.CAR && fuel == null

    /** What choosing it sets. The rest (avoid tolls, the charge now) belongs to the trip. */
    fun applyTo(o: RouteOptions): RouteOptions {
        val plain = o.anyVehicle(kind).copy(ownVehicle = id)
        return when {
            kind == Vehicle.TRUCK -> plain.copy(truckHeightM = heightM, truckWeightT = weightT)
            kind != Vehicle.CAR -> plain
            fuel != null -> plain.copy(evRangeKm = 0)
            else -> plain.copy(evRangeKm = rangeKm, evBatteryKwh = batteryKwh, evMaxKw = maxKw, evPlugs = plugs)
        }
    }
}

/** Any vehicle of that kind: nothing more is known about its battery. */
fun RouteOptions.anyVehicle(kind: Vehicle): RouteOptions = RouteOptions().let {
    copy(vehicle = kind, ownVehicle = it.ownVehicle, evBatteryKwh = it.evBatteryKwh, evMaxKw = it.evMaxKw, evPlugs = it.evPlugs)
}

/** The chosen vehicle, unless the options are another's by now (a link's, or it was deleted). */
fun List<OwnVehicle>.chosen(o: RouteOptions, fuel: CarFuel): OwnVehicle? =
    firstOrNull { it.id == o.ownVehicle }?.takeIf { it.applyTo(o) == o && (it.kind != Vehicle.CAR || it.electric || it.fuel == fuel) }
