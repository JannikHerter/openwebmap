package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.ModeTime
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.text.directionsLinkIn
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text
import org.openwebmap.app.testing.withTripTime
import org.openwebmap.app.ui.RouteLoad

class ModeTimesTest : ViewModelTestBase() {
    private val to = Place("park", "Rheinpark", LngLat(6.9745, 50.948))
    private val route = "/api/route/route"
    private val transit = "/api/transit/v6/plan"

    private fun planTransit() {
        http.on(transit) { ok(fixture("transit/plan-koeln-duesseldorf.json")) }
        container.settings.update { it.copy(transit = true) }
        vm.directionsTo(to)
        idle()
        assertEquals(RouteLoad.READY, vm.ui.value.routeLoad)
    }

    @Test
    fun `a loop checks its ends and chosen stops but skips the generated points`() {
        val start = Place("start", "Start", LngLat(6.9583, 50.9413))
        val label = app.getString(R.string.roundTripPoint)
        vm.openDirections(from = start)
        vm.roundTrip(25, label)
        vm.pickStop(1)
        vm.choose(to.copy(name = label))
        assertEquals(listOf(start.lngLat, null, to.lngLat, null, start.lngLat), vm.ui.value.stopsToReach(label))
    }

    @Test
    fun `the full route and a full failure both win over late estimates without reloading the other tabs`() {
        val held = CompletableDeferred<Unit>()
        val estimate = ok(fixture("route/koeln-bike.json"))
        http.on(route) {
            if (it.json["directions_type"].text == "none") {
                if (it.json["costing"].text != "auto") held.await()
                estimate
            } else if (it.json["costing"].text == "pedestrian") {
                HttpResponse(400, fixture("route/error-154.json"))
            } else ok(withTripTime(estimate.body, 713.25))
        }
        planTransit()
        val previous = vm.ui.value.modeTimes
        assertEquals(setOf("CAR", "TRANSIT"), previous.keys)
        assertTrue(previous.values.all { it != null })
        vm.setMode(TravelMode.BIKE)
        idle()
        assertEquals(ModeTime(713.25), vm.ui.value.modeTimes["BIKE"])
        vm.setMode(TravelMode.WALK)
        idle()
        assertEquals(RouteLoad.TOO_FAR, vm.ui.value.routeLoad)
        val ready = vm.ui.value.modeTimes
        assertEquals(previous + mapOf("BIKE" to ModeTime(713.25), "WALK" to null), ready)
        held.complete(Unit)
        idle()
        assertSame(ready, vm.ui.value.modeTimes)
        assertEquals(3, http.to(route).count { it.json["directions_type"].text == "none" })
        assertEquals(1, http.to(transit).size)
    }

    @Test
    fun `a new trip clears partial results and rejects a late answer even after returning to the same points`() {
        val old = CompletableDeferred<Unit>()
        val new = CompletableDeferred<Unit>()
        var first = true
        http.on(route) {
            if (it.json["costing"].text == "bicycle") {
                if (first) {
                    withContext(NonCancellable) { old.await() }
                } else new.await()
            }
            ok(fixture("route/koeln-bike.json"))
        }
        planTransit()
        assertTrue("CAR" in vm.ui.value.modeTimes)
        assertFalse("BIKE" in vm.ui.value.modeTimes)
        first = false
        assertTrue(vm.moveWaypoint(to.id, "destination", LngLat(6.9, 50.95)))
        idle()
        assertFalse("BIKE" in vm.ui.value.modeTimes)
        assertTrue(vm.moveWaypoint(vm.ui.value.to!!.id, "destination", to.lngLat))
        idle()
        old.complete(Unit)
        idle()
        assertFalse("BIKE" in vm.ui.value.modeTimes)
        new.complete(Unit)
        idle()
        assertTrue("BIKE" in vm.ui.value.modeTimes)
    }

    @Test
    fun `offline the selected route goes first and without a covering region reconnecting keeps the comparison`() {
        val selected = CompletableDeferred<Unit>()
        val bike = CompletableDeferred<Unit>()
        http.on(route) {
            when (it.json["costing"].text) {
                "pedestrian" -> {
                    selected.await()
                    HttpResponse(400, fixture("route/error-154.json"))
                }
                "bicycle" -> {
                    bike.await()
                    ok(fixture("route/koeln-bike.json"))
                }
                // (the recorded drive has other ends: the app would ask if a closure is why)
                else -> ok(fixture("route/koeln-bike.json"))
            }
        }
        container.settings.update { it.copy(mode = TravelMode.WALK, offline = true) }
        vm.directionsTo(to)
        idle()
        assertEquals("pedestrian", http.to(route).single().json["costing"].text)
        assertTrue(http.to(transit).isEmpty())
        selected.complete(Unit)
        idle()
        val shown = vm.ui.value.modeTimes
        assertTrue("CAR" in shown && "BIKE" !in shown)
        vm.setOfflineMode(false)
        idle()
        assertSame(shown, vm.ui.value.modeTimes)
        bike.complete(Unit)
        idle()
        assertTrue("BIKE" in vm.ui.value.modeTimes)
        assertEquals(3, http.to(route).size)
        vm.setTransit()
        idle()
        assertEquals(3, http.to(route).size)
    }

    @Test
    fun `the public transport tab's time keeps to regional transport and goes when that setting changes`() {
        val held = CompletableDeferred<Unit>()
        http.on(route) { ok(fixture("route/koeln-bike.json")) }
        http.on(transit) {
            if (it.param("transitModes") == null) held.await()
            ok(fixture("transit/plan-koeln-duesseldorf.json"))
        }
        container.settings.update { it.copy(regionalOnly = true) }
        vm.directionsTo(to)
        idle()
        val quick = http.to(transit).single()
        assertEquals("1", quick.param("numItineraries"))
        assertTrue(quick.param("transitModes").orEmpty().contains("REGIONAL_RAIL"))
        vm.setTransit()
        idle()
        assertTrue("TRANSIT" in vm.ui.value.modeTimes)
        vm.setRegionalOnly(false)
        idle()
        assertFalse("TRANSIT" in vm.ui.value.modeTimes)
        held.complete(Unit)
        idle()
        assertTrue("TRANSIT" in vm.ui.value.modeTimes)
    }

    @Test
    fun `a linked trip keeps regional transport for the return preview and leaves the next trip alone`() {
        http.on(route) { ok(fixture("route/koeln-bike.json")) }
        http.on(transit) { ok(fixture("transit/plan-koeln-duesseldorf.json")) }
        val link = "https://openwebmap.org/?dir=6.9583,50.9430;6.7942,51.2199&mode=transit"
        vm.onIncoming(directionsLinkIn("$link&reg=1")!!)
        idle()
        vm.setMode(TravelMode.WALK)
        vm.swap()
        idle()
        val quick = http.to(transit).last()
        assertEquals("1", quick.param("numItineraries"))
        assertTrue("REGIONAL_RAIL" in quick.param("transitModes").orEmpty())
        val before = http.to(transit).size
        vm.setOuting(ApproachMode.TRANSIT)
        idle()
        val outing = http.to(transit).drop(before)
        assertTrue(outing.isNotEmpty() && outing.all { it.param("transitModes") == quick.param("transitModes") })
        vm.setTransit()
        idle()
        assertEquals(quick.param("transitModes"), http.to(transit).last().param("transitModes"))
        vm.setOptions { copy(bikeOnBoard = true) }
        idle()
        assertEquals(quick.param("transitModes"), http.to(transit).last().param("transitModes"))
        vm.setWheelchair(true)
        idle()
        assertEquals(quick.param("transitModes"), http.to(transit).last().param("transitModes"))
        vm.directionsTo(to)
        idle()
        assertNull(http.to(transit).last().param("transitModes"))
    }

    @Test
    fun `changing the time and the options cancels earlier comparisons`() {
        val held = CompletableDeferred<Unit>()
        var cancelled = 0
        http.on(route) {
            if (it.json["costing"].text == "bicycle") {
                try {
                    held.await()
                } finally {
                    if (!held.isCompleted) cancelled++
                }
            }
            ok(fixture("route/koeln-bike.json"))
        }
        planTransit()
        vm.setTripTime(1_800_000_000_000L, arriveBy = true)
        idle()
        vm.setOptions { copy(avoidTolls = true) }
        idle()
        assertEquals(2, cancelled)
        assertFalse("BIKE" in vm.ui.value.modeTimes)
        held.complete(Unit)
        idle()
        assertTrue("BIKE" in vm.ui.value.modeTimes)
        assertEquals(9, http.to(route).size)
    }
}
