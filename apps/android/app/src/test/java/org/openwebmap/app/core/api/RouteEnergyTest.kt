package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle

class RouteEnergyTest {
    private fun drive(km: Double, minutes: Int): Route {
        val step = Maneuver(1, "", lengthM = km * 1000, timeS = minutes * 60.0, beginShapeIndex = 0, endShapeIndex = 1)
        return Route("r", TravelMode.CAR, shape = listOf(LngLat(0.0, 0.0), LngLat(km / 111.195, 0.0)), maneuvers = listOf(step), lengthM = step.lengthM, timeS = step.timeS)
    }

    private val options = RouteOptions(eco = true, avoidTolls = true, avoidFerries = true, avoidHighways = true)
    private val selected = drive(100.0, 100)
    private val lower = drive(90.0, 90)

    @Test
    fun `compares late alternatives with the current choice and shows the time tradeoff`() {
        val routes = listOf(selected, lower, drive(80.0, 95))
        assertNull(routeEnergy(routes.take(1), 0, options))
        val choice = checkNotNull(routeEnergy(routes, 0, options))
        assertEquals(listOf(56, 50, 50), choice.tenths)
        assertEquals(EnergySaving(1, 6, -10), choice.saving)
        assertNull(routeEnergy(routes, 1, options)?.saving)
        assertEquals(listOf(45, 40, 40), routeEnergy(routes, 0, options, CarFuel.DIESEL)?.tenths)
        val slower = listOf(drive(100.0, 80), drive(90.0, 90))
        assertEquals(10, routeEnergy(slower, 0, options)?.saving?.minutesExtra)
    }

    @Test
    fun `skips cheaper routes with warnings, incomplete timing or avoided features`() {
        val cheap = drive(75.0, 75)
        for (blocked in listOf(
            cheap.copy(hasToll = true), cheap.copy(hasFerry = true), cheap.copy(hasHighway = true),
            cheap.copy(passesClosure = true), cheap.copy(timeRestricted = true), cheap.copy(plannedImpossible = true),
            cheap.copy(maneuvers = emptyList()), cheap.copy(speedIncomplete = true),
        )) {
            assertEquals(2, routeEnergy(listOf(selected, blocked, lower), 0, options)?.saving?.index)
        }
        val planned = listOf(selected, lower).map { it.copy(departAt = 1000L, plannedAvoided = 0) }
        assertNull(routeEnergy(planned, 0, options.copy(avoidPlanned = true))?.saving)
    }

    @Test
    fun `does not suggest a drive on an unsupported vehicle or without charging times`() {
        val routes = listOf(selected, lower)
        assertNull(routeEnergy(routes, 0, options.copy(vehicle = Vehicle.MOTORCYCLE)))
    }

    @Test
    fun `compares kWh and extra minutes only within the range`() {
        // 100 km at 75 km/h (14.5 kWh of a mid-size car) and 90 at 60, at 10 degrees
        val routes = listOf(drive(100.0, 80), lower)
        fun at(own: RouteOptions) = routeEnergy(routes, 0, own, use = tripUse(routes[0]))
        assertEquals(EnergyChoice(listOf(170, 140), EnergySaving(1, 30, 10)), at(options.copy(evRangeKm = 200)))
        // a car that needs a third less than a mid-size one
        assertEquals(listOf(110, 93), at(options.copy(evRangeKm = 200, evBatteryKwh = 20.7))?.tenths)
        // with 80 % of 130 km the drive has to charge on the way
        assertNull(at(options.copy(evRangeKm = 130))?.saving)
    }
}
