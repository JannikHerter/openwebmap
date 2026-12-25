package org.openwebmap.app.core.model

/*
 * A rough energy estimate per route from the average speed of each stretch (a typical mid-size
 * car; real use depends on the car, load, weather and driving). A port of the web app's
 * directions/fuel.ts: points (speed km/h, use per 100 km) of a U-shaped curve, slow city
 * traffic and fast motorway driving cost the most.
 */

private val PETROL_L = listOf(10.0 to 11.0, 30.0 to 7.8, 60.0 to 5.6, 90.0 to 5.4, 110.0 to 6.3, 130.0 to 7.6, 160.0 to 10.0)
private val EV_KWH = listOf(10.0 to 17.0, 30.0 to 13.0, 60.0 to 13.5, 90.0 to 15.5, 110.0 to 18.5, 130.0 to 22.0, 160.0 to 29.0)

/** Tailpipe CO₂ per litre. HYBRID is a non-plug-in petrol hybrid. Sources in docs/android.md. */
enum class CarFuel(val co2KgPerL: Double) {
    PETROL(2.31), DIESEL(2.64), HYBRID(2.31),
}

// Relative to the petrol curve. Slow stretches stand in for stop-start traffic, where a
// hybrid saves more. Interpolate the saving between city and open-road speeds.
private val HYBRID_FACTOR = listOf(30.0 to 0.65, 90.0 to 0.90)

private fun interpolate(curve: List<Pair<Double, Double>>, kmh: Double): Double {
    if (kmh <= curve.first().first) return curve.first().second
    if (kmh >= curve.last().first) return curve.last().second
    for (i in 1 until curve.size) {
        val (v1, c1) = curve[i]
        val (v0, c0) = curve[i - 1]
        if (kmh <= v1) return c0 + (c1 - c0) * (kmh - v0) / (v1 - v0)
    }
    return curve.last().second
}

/** An electric mid-size car at a steady speed on a flat road in mild weather. */
fun evKwhPer100Km(kmh: Double): Double = interpolate(EV_KWH, kmh)

/** Litres of fuel (with the CO₂ they make) or kWh, for a route's maneuvers. */
data class Energy(val amount: Double, val co2Kg: Double? = null)

fun energyEstimate(maneuvers: List<Maneuver>, electric: Boolean, fuel: CarFuel = CarFuel.PETROL): Energy {
    var amount = 0.0
    for (m in maneuvers) {
        if (m.lengthM <= 0 || m.timeS <= 0) continue
        val kmh = m.lengthM / 1000 / (m.timeS / 3600)
        val rate = if (electric) evKwhPer100Km(kmh) else interpolate(PETROL_L, kmh) * when (fuel) {
            CarFuel.PETROL -> 1.0
            CarFuel.DIESEL -> 0.80
            CarFuel.HYBRID -> interpolate(HYBRID_FACTOR, kmh)
        }
        amount += rate * m.lengthM / 100_000
    }
    return if (electric) Energy(amount) else Energy(amount, amount * fuel.co2KgPerL)
}
