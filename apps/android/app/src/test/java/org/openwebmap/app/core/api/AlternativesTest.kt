package org.openwebmap.app.core.api

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.fixtureJson
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min

/** Ports apps/web/src/directions/alternatives.test.ts. */
class AlternativesTest {
    /** Metres per degree of longitude at 48° N (the synthetic routes lie there). */
    private val lonM = 111_320 * cos(48 * PI / 180)
    private val latM = 110_540.0

    /** A point `x` km east and `y` km north of 9° E, 48° N. */
    private fun km(x: Double, y: Double) = LngLat(9 + x * 1000 / lonM, 48 + y * 1000 / latM)
    private fun km(x: Int, y: Int) = km(x.toDouble(), y.toDouble())

    /** How far east of 9° E a spot is, in km. */
    private fun ExcludedSpot.x() = (lon - 9) * lonM / 1000

    /** A route through the given points at `kmh`, one maneuver per segment (or as `highway` says). */
    private fun route(points: List<LngLat>, kmh: Double = 60.0, highway: (Int) -> Boolean = { false }): Route {
        val maneuvers = ArrayList<Maneuver>()
        var lengthM = 0.0
        for (i in 0 until points.size - 1) {
            val len = distanceM(points[i], points[i + 1])
            lengthM += len
            maneuvers += Maneuver(
                type = if (i == 0) 1 else 10,
                instruction = "",
                lengthM = len,
                timeS = len / (kmh / 3.6),
                beginShapeIndex = i,
                endShapeIndex = i + 1,
                highway = highway(i),
            )
        }
        maneuvers += Maneuver(4, "", lengthM = 0.0, timeS = 0.0, beginShapeIndex = points.size - 1, endShapeIndex = points.size - 1)
        return Route(
            id = "r",
            mode = TravelMode.CAR,
            shape = points,
            maneuvers = maneuvers,
            lengthM = lengthM,
            timeS = maneuvers.sumOf { it.timeS },
        )
    }

    /** 20 km due east. */
    private val straight = route(listOf(km(0, 0), km(5, 0), km(10, 0), km(15, 0), km(20, 0)))

    /** The same, but 2 km north of it between km 6 and km 14. */
    private val around = route(listOf(km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)))
    private val south = route(listOf(km(0, 0), km(6, 0), km(6, -2), km(14, -2), km(14, 0), km(20, 0)), 58.0)

    // ---- timeline, limits ----

    @Test
    fun `compares the final estimates with the other measure as tie breaker`() {
        val routes = listOf(
            straight.copy(timeS = 660.0, lengthM = 12000.0),
            straight.copy(timeS = 600.0, lengthM = 11000.0),
            straight.copy(timeS = 600.0, lengthM = 10000.0),
        )
        assertEquals(2, routes.fastestRouteIndex())
        assertEquals(2, routes.shortestRouteIndex())
        val choice = routes + straight.copy(timeS = 700.0, lengthM = 9000.0)
        assertEquals(2, choice.fastestRouteIndex())
        assertEquals(3, choice.shortestRouteIndex())
    }

    @Test
    fun `finds every kilometre of a long ferry, and nothing 100 m beside it`() {
        fun lonM(lat: Double) = 111_320 * cos(lat * PI / 180)
        val (a, b) = listOf(km(0, 0), km(200, 240))
        val index = RouteIndex(listOf(a, b), doubleArrayOf(0.0, 300_000.0))
        for (i in 0..300) {
            val f = i / 300.0
            val lat = a.lat + (b.lat - a.lat) * f
            val lon = a.lon + (b.lon - a.lon) * f
            assertEquals(i * 1000.0, index.nearest(LngLat(lon, lat))!!.alongM, 0.5)
            assertNull(index.nearest(LngLat(lon + 100 / lonM(lat), lat)))
        }
    }

    @Test
    fun `spreads each maneuver's time over its length`() {
        val line = timeline(route(listOf(km(0, 0), km(1, 0), km(3, 0)), 36.0)) // 10 m/s
        assertEquals(3000.0, line.metres[2], 5.0)
        assertEquals(100.0, line.seconds[1], 0.5)
        assertEquals(300.0, line.seconds[2], 0.5)
    }

    @Test
    fun `allows 25 % more time, and two minutes on short trips`() {
        assertEquals(4500.0, maxAlternativeTimeS(3600.0), 0.0)
        assertEquals(420.0, maxAlternativeTimeS(300.0), 0.0)
    }

    @Test
    fun `asks 15 % of the route as road of its own, between 1 and 10 km`() {
        assertEquals(6_000.0, minOwnM(40_000.0), 0.0)
        assertEquals(1_000.0, minOwnM(3_000.0), 0.0)
        assertEquals(10_000.0, minOwnM(800_000.0), 0.0)
    }

    @Test
    fun `asks less of a bike route and a fifth of a walk, 300 m to 2 km`() {
        assertEquals(6_000.0, minOwnM(40_000.0, TravelMode.BIKE), 0.0)
        assertEquals(500.0, minOwnM(3_000.0, TravelMode.BIKE), 0.0)
        assertEquals(600.0, minOwnM(3_000.0, TravelMode.WALK), 1e-9)
        assertEquals(300.0, minOwnM(1_000.0, TravelMode.WALK), 0.0)
        assertEquals(2_000.0, minOwnM(30_000.0, TravelMode.WALK), 0.0)
    }

    // ---- rejection on foot ----

    /** A 3 km walk east, and one a block north (100 m) between 1 km and 1.6 km: 800 m its own. */
    private val walk = route(listOf(km(0, 0), km(1, 0), km(1.6, 0.0), km(3, 0)), 5.0)
    private val block = route(listOf(km(0, 0), km(1, 0), km(1.0, 0.1), km(1.6, 0.1), km(1.6, 0.0), km(3, 0)), 5.0)

    @Test
    fun `offers another street for a fifth of the walk, which by car would be too little`() {
        assertEquals(Rejection.SIMILAR, rejection(Prepared(block), listOf(Prepared(walk))))
        assertNull(rejection(Prepared(block), listOf(Prepared(walk)), TravelMode.WALK))
    }

    @Test
    fun `still drops a loop round the spot on foot`() {
        val loop = route(listOf(km(0, 0), km(1, 0), km(1.0, 0.3), km(1.05, 0.3), km(1.05, 0.0), km(3, 0)), 5.0)
        assertEquals(Rejection.DETOUR, rejection(Prepared(loop), listOf(Prepared(walk)), TravelMode.WALK))
    }

    // ---- compare ----

    @Test
    fun `finds no road of its own on the same route`() {
        assertEquals(Comparison(0.0, emptyList()), compare(Prepared(straight), Prepared(straight)))
    }

    @Test
    fun `finds a long, slanted ferry shared, so nearly the same trip is no choice`() {
        val ferry = route(listOf(km(0, 0), km(20, 0), km(200, 240), km(220, 240)))
        assertEquals(Comparison(0.0, emptyList()), compare(Prepared(ferry), Prepared(ferry)))
        // another street for 4 km on the way to the port
        val street = route(listOf(km(0, 0), km(5, 0), km(5, 1), km(7, 1), km(7, 0), km(20, 0), km(200, 240), km(220, 240)))
        assertEquals(4_000.0, compare(Prepared(street), Prepared(ferry)).ownM, 50.0)
        assertEquals(Rejection.SIMILAR, rejection(Prepared(street), listOf(Prepared(ferry))))
    }

    @Test
    fun `measures a stretch on another road, its time and the time it replaces`() {
        val (ownM, detours) = compare(Prepared(around), Prepared(straight))
        // 2 + 8 + 2 km apart (less the few metres where the two still lie together)
        assertTrue(ownM > 11_500 && ownM < 12_100)
        assertEquals(1, detours.size)
        // 12 km at 60 km/h against the 8 km it replaces
        assertEquals(720.0, detours[0].timeS, 5.0)
        assertEquals(480.0, detours[0].replacedS, 5.0)
    }

    @Test
    fun `sees a road that crosses the other (a bridge) as no rejoin`() {
        // north of the straight route, then over it at km 10 (on a sample: 16,000 m along, the
        // east-west legs measure 0.2 % longer than their nominal km), south of it, and back onto
        // it at km 16
        val crossing = route(
            listOf(
                km(0, 0), km(4, 0), km(4.0, 2.9895), km(10.0, 2.9895),
                km(10, -3), km(16, -3), km(16, 0), km(20, 0),
            ),
        )
        val detours = compare(Prepared(crossing), Prepared(straight)).detours
        assertEquals(1, detours.size)
        assertEquals(4_000.0, detours[0].fromM, 50.0)
        assertEquals(28_000.0, detours[0].toM, 50.0)
        assertEquals(12_000 / (60 / 3.6), detours[0].replacedS, 5.0) // 720 s
    }

    @Test
    fun `sees a road that crosses the other at a shallow angle as no rejoin`() {
        // north of the straight route, then across it at 12° between km 8 and 12 (~190 m within
        // 20 m of it: two samples or more), south of it, and back onto it at km 16
        val shallow = route(
            listOf(
                km(0, 0), km(4, 0), km(4, 2), km(8, 2), km(8.0, 0.425),
                km(12.0, -0.425), km(12, -2), km(16, -2), km(16, 0), km(20, 0),
            ),
        )
        val detours = compare(Prepared(shallow), Prepared(straight)).detours
        assertEquals(1, detours.size)
        assertEquals(4_000.0, detours[0].fromM, 50.0)
    }

    @Test
    fun `keeps two stretches apart with a short piece of the same road between them`() {
        // north of it between km 4 and 8, and between km 8.15 and 12: back on it for 150 m
        val twice = route(
            listOf(
                km(0, 0), km(4, 0), km(4, 1), km(8, 1), km(8, 0),
                km(8.15, 0.0), km(8.15, 1.0), km(12, 1), km(12, 0), km(20, 0),
            ),
        )
        assertEquals(2, compare(Prepared(twice), Prepared(straight)).detours.size)
    }

    @Test
    fun `finds where a road leaving at a shallow angle parts, not where it is 20 m away`() {
        // off at 15° at km 10.08, back at 15° at km 10.68: still within 20 m of the route for
        // ~75 m after parting, but going another way
        val shallow = route(listOf(km(0, 0), km(10.08, 0.0), km(10.38, 0.0804), km(10.68, 0.0), km(20, 0)))
        val parting = Prepared(shallow).metres[1]
        val d = compare(Prepared(shallow), Prepared(straight)).detours.first()
        assertTrue(abs(d.fromM - parting) < 12)
    }

    @Test
    fun `ignores where two shapes of one road lie a few metres apart`() {
        // 10 m north for 1 km: a carriageway drawn apart, not another road
        val wobble = route(listOf(km(0, 0), km(9, 0), km(9.0, 0.01), km(10.0, 0.01), km(10, 0), km(20, 0)))
        assertEquals(0.0, compare(Prepared(wobble), Prepared(straight)).ownM, 0.0)
    }

    // ---- rejection ----

    private val best = Prepared(straight)

    @Test
    fun `offers another road for long enough that isn't much slower`() {
        assertNull(rejection(Prepared(around), listOf(best)))
    }

    @Test
    fun `drops a much slower route`() {
        val slow = route(listOf(km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)), 40.0)
        assertEquals(Rejection.SLOW, rejection(Prepared(slow), listOf(best)))
    }

    @Test
    fun `drops a loop round the excluded spot`() {
        // leaves at km 10, drives 1.5 km north and back, goes on from km 10: 3 km for 0 replaced
        val loop = route(listOf(km(0, 0), km(10, 0), km(10.1, 1.5), km(9.9, 1.5), km(10.0, 0.02), km(20, 0)))
        assertEquals(Rejection.DETOUR, rejection(Prepared(loop), listOf(best)))
    }

    @Test
    fun `drops a short exit-and-rejoin too, though it is no road of its own`() {
        // off the road at km 10 for 40 m out, 40 m along and 40 m back, at 6 km/h (~72 s for ~2 s)
        val fast = route(listOf(km(0, 0), km(10, 0), km(10.0, 0.04), km(10.04, 0.04), km(10.04, 0.0), km(20, 0)))
        val maneuvers = fast.maneuvers.mapIndexed { i, m -> if (i in 1..3) m.copy(timeS = m.lengthM / (6 / 3.6)) else m }
        val exit = fast.copy(maneuvers = maneuvers, timeS = maneuvers.sumOf { it.timeS })
        val detours = compare(Prepared(exit), Prepared(straight)).detours
        assertEquals(1, detours.size)
        assertTrue(detours[0].ownM < 150)
        assertEquals(Rejection.DETOUR, rejection(Prepared(exit), listOf(Prepared(straight))))
    }

    /** `points` with the segments `slow` (indexes) driven at `kmh`. */
    private fun slowed(points: List<LngLat>, slow: List<Int>, kmh: Double): Route {
        val fast = route(points)
        val maneuvers = fast.maneuvers.mapIndexed { i, m -> if (i in slow) m.copy(timeS = m.lengthM / (kmh / 3.6)) else m }
        return fast.copy(maneuvers = maneuvers, timeS = maneuvers.sumOf { it.timeS })
    }

    @Test
    fun `sees a short exit-and-rejoin between two of the regular samples`() {
        // 25 m out, 10 m along, 25 m back, all between the samples at 10,000 and 10,100 m (the
        // 10.03 km to it measure 10,019 m), at 5 km/h
        val exit = slowed(
            listOf(km(0, 0), km(10.03, 0.0), km(10.03, 0.025), km(10.04, 0.025), km(10.04, 0.0), km(20, 0)),
            listOf(1, 2, 3),
            5.0,
        )
        assertEquals(Rejection.DETOUR, rejection(Prepared(exit), listOf(Prepared(straight))))
    }

    @Test
    fun `sees a short, shallow loop off the road and back (18°, between two samples)`() {
        // up at 18° for 30 m and back down: 10 m off at its tip, 10,020–10,080 m along, at
        // 3.6 km/h. At its three corners the direction over 20 m is within 10° of the road's,
        // in the middle of its two pieces it isn't
        val x = 10_020 / 998.88 // km to 10,020 m along at this latitude
        val loop = slowed(listOf(km(0, 0), km(x, 0.0), km(x + 0.03, 0.0097), km(x + 0.06, 0.0), km(20, 0)), listOf(1, 2), 3.6)
        assertEquals(1, compare(Prepared(loop), Prepared(straight)).detours.size)
        assertEquals(Rejection.DETOUR, rejection(Prepared(loop), listOf(Prepared(straight))))
    }

    @Test
    fun `sees a short loop right after a good stretch apart (back on the road for 20 m between)`() {
        // around the road between km 4 and 8 (6 km for 4: fine), back on it for 20 m, then 40 m
        // out, 40 m along and 40 m back at 6 km/h (~72 s for ~2 s). Joined, the loop's time
        // hides in the good stretch's; each part is checked as well
        val x = 8 + 20 / 998.88 // 20 m after km 8
        val both = slowed(
            listOf(
                km(0, 0), km(4, 0), km(4, 1), km(8, 1), km(8, 0),
                km(x, 0.0), km(x, 0.04), km(x + 0.04, 0.04), km(x + 0.04, 0.0), km(20, 0),
            ),
            listOf(5, 6, 7),
            6.0,
        )
        val detours = compare(Prepared(both), Prepared(straight)).detours
        assertEquals(1, detours.size)
        assertEquals(2, detours[0].parts.size)
        assertEquals(Rejection.DETOUR, rejection(Prepared(both), listOf(Prepared(straight))))
        // without the loop it is offered
        val good = route(listOf(km(0, 0), km(4, 0), km(4, 1), km(8, 1), km(8, 0), km(20, 0)))
        assertNull(rejection(Prepared(good), listOf(Prepared(straight))))
    }

    @Test
    fun `measures a turn into a side road and back from where it leaves`() {
        // 18 m into a side road at km 10 and back (within 20 m of the route all the time), slowly
        val stub = slowed(listOf(km(0, 0), km(10, 0), km(10.0, 0.018), km(10, 0), km(20, 0)), listOf(1, 2), 2.0)
        assertTrue(compare(Prepared(stub), Prepared(straight)).detours.sumOf { it.ownM } > 30)
        assertEquals(Rejection.DETOUR, rejection(Prepared(stub), listOf(Prepared(straight))))
    }

    @Test
    fun `drops a choice that drives back along the road for a bit`() {
        assertNull(rejection(Prepared(around), listOf(Prepared(straight))))
        // the same, but turning back for 500 m at km 3 first (a little faster, to stay within
        // the time limit)
        val back = route(
            listOf(km(0, 0), km(3, 0), km(2.5, 0.0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)),
            70.0,
        )
        assertEquals(Rejection.DETOUR, rejection(Prepared(back), listOf(Prepared(straight))))
    }

    @Test
    fun `drops a detour of more than twice the time of the stretch it replaces`() {
        // 1 km of the route replaced by 2 + 1 + 2 km
        val far = route(listOf(km(0, 0), km(9, 0), km(9, 2), km(10, 2), km(10, 0), km(20, 0)))
        assertEquals(Rejection.DETOUR, rejection(Prepared(far), listOf(best)))
    }

    @Test
    fun `drops a route with too little road of its own`() {
        // 1.4 km apart from the route: less than 15 % of 20 km
        val little = route(listOf(km(0, 0), km(9, 0), km(9.0, 0.2), km(10.0, 0.2), km(10, 0), km(20, 0)))
        assertEquals(Rejection.SIMILAR, rejection(Prepared(little), listOf(best)))
    }

    // 800 km due east; bumps of the given length, 100 m north of it, at 200, 400 and 600 km
    private val long by lazy { Prepared(route(listOf(km(0, 0), km(800, 0)), 100.0)) }

    private fun bumpy(lengthKm: Double) = route(
        listOf(km(0, 0)) + listOf(200.0, 400.0, 600.0).flatMap { x ->
            listOf(km(x, 0.0), km(x, 0.1), km(x + lengthKm, 0.1), km(x + lengthKm, 0.0))
        } + km(800, 0),
        100.0,
    )

    @Test
    fun `on a long trip, counts only the road that is really its own`() {
        // three 280 m stretches beside the road: under 1.5 km of its own, not the 10 km asked
        val own = compare(Prepared(bumpy(0.28)), long).ownM
        assertTrue(own > 3 * 280 && own < 3 * 500)
        assertEquals(Rejection.SIMILAR, rejection(Prepared(bumpy(0.28)), listOf(long)))
    }

    @Test
    fun `on a long trip, sees a short exit-and-rejoin as a detour`() {
        // off at km 400, 1 km north and back to km 400.05: 2 km for 50 m
        val loop = route(listOf(km(0, 0), km(400, 0), km(400, 1), km(400.05, 1.0), km(400.05, 0.0), km(800, 0)), 100.0)
        assertEquals(Rejection.DETOUR, rejection(Prepared(loop), listOf(long)))
    }

    @Test
    fun `drops a route from or to somewhere else, however quick`() {
        // 1.2 km from the start: the router took another road there
        val later = route(listOf(km(1.2, 0.0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)), 90.0)
        val short = route(listOf(km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(18.8, 0.0)), 90.0)
        assertEquals(Rejection.ELSEWHERE, rejection(Prepared(later), listOf(best)))
        assertEquals(Rejection.ELSEWHERE, rejection(Prepared(short), listOf(best)))
    }

    @Test
    fun `compares with every listed route, not only the best`() {
        assertNull(rejection(Prepared(around), listOf(best, Prepared(south))))
        assertEquals(Rejection.SIMILAR, rejection(Prepared(around), listOf(best, Prepared(around))))
    }

    @Test
    fun `measures the time limit from the quickest listed route`() {
        // the router's best (by cost) is slower than the alternative it gave
        val slowBest = Prepared(route(listOf(km(0, 0), km(10, 0), km(20, 0)), 40.0))
        val quick = Prepared(route(listOf(km(0, 0), km(6, 0), km(6, -2), km(14, -2), km(14, 0), km(20, 0)), 90.0))
        val candidate = Prepared(route(listOf(km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)), 55.0))
        assertNull(rejection(candidate, listOf(slowBest)))
        assertEquals(Rejection.SLOW, rejection(candidate, listOf(slowBest, quick)))
    }

    // ---- pickAlternatives ----

    @Test
    fun `keeps the quickest first and drops duplicates`() {
        val picked = pickAlternatives(listOf(straight), listOf(south, around, around))
        assertEquals(2, picked.size)
        assertTrue(picked[0] === around && picked[1] === south)
    }

    @Test
    fun `fills the list up to three routes`() {
        val north3 = route(listOf(km(0, 0), km(4, 0), km(4, 3), km(16, 3), km(16, 0), km(20, 0)), 64.0)
        val picked = pickAlternatives(listOf(straight, south), listOf(around, north3))
        assertEquals(1, picked.size)
        assertTrue(picked[0] === around)
        assertEquals(emptyList<Route>(), pickAlternatives(listOf(straight, south, around), listOf(north3)))
    }

    // ---- exclusionSpots ----

    @Test
    fun `spreads spots over the middle of the route, in its direction`() {
        val spots = exclusionSpots(straight)
        assertEquals(3, spots.size)
        assertEquals(10.0, spots[0].x(), 0.5)
        assertEquals(6.0, spots[1].x(), 0.5)
        assertEquals(14.0, spots[2].x(), 0.5)
        for (s in spots) {
            assertEquals(90, s.heading)
            assertEquals(45, s.headingTolerance)
        }
    }

    @Test
    fun `moves a spot off the motorway to an ordinary road nearby`() {
        // motorway from km 2 to km 18, but for a road from km 8 to km 9 (a stretch between two
        // motorways)
        val pts = listOf(km(0, 0), km(2, 0), km(8, 0), km(9, 0), km(18, 0), km(20, 0))
        val r = route(pts, 100.0) { it == 1 || it == 3 }
        // the middle (km 10) moves to the road, 60 m short of its end (a junction)
        assertEquals(8.94, exclusionSpots(r)[0].x(), 0.05)
    }

    @Test
    fun `uses the motorway when the route has nothing else`() {
        val r = route(listOf(km(0, 0), km(20, 0), km(40, 0)), 120.0) { true }
        assertEquals(3, exclusionSpots(r).size)
    }

    @Test
    fun `keeps away from junctions and from the ends`() {
        // maneuvers every 500 m: all spots lie at least 60 m from them
        val pts = List(41) { km(it * 0.5, 0.0) }
        for (s in exclusionSpots(route(pts))) {
            val x = s.x() * 1000
            assertTrue(min(x % 500, 500 - x % 500) >= 59)
            assertTrue(x > 2_000 && x < 18_000)
        }
    }

    @Test
    fun `gives none on a short route`() {
        assertEquals(emptyList<ExcludedSpot>(), exclusionSpots(route(listOf(km(0, 0), km(1.5, 0.0)))))
    }

    @Test
    fun `gives a walk of 1,5 km spots, nearer the ends and junctions`() {
        val pts = (0..15).map { km(it * 0.1, 0.0) }
        val spots = exclusionSpots(route(pts, 5.0), mode = TravelMode.WALK)
        assertTrue(spots.isNotEmpty())
        for (s in spots) {
            val x = s.x() * 1000
            assertTrue("$x m to a junction", min(x % 100, 100 - x % 100) >= 19)
            assertTrue("$x m", x >= 199 && x <= 1_301)
        }
    }

    @Test
    fun `puts no spot in a roundabout`() {
        val r = route(listOf(km(0, 0), km(9.9, 0.0), km(10.1, 0.0), km(20, 0)))
        // enter the roundabout (km 9.9–10.1)
        val withRoundabout = r.copy(maneuvers = r.maneuvers.mapIndexed { i, m -> if (i == 1) m.copy(type = 26) else m })
        for (s in exclusionSpots(withRoundabout)) assertTrue(s.x() < 9.9 || s.x() > 10.1)
    }

    // ---- Geisingen → Reutlingen (recorded) ----

    // Valhalla: one route, B 312 over the Honauer Steige. The Holzelfinger Steige (L 387) shares
    // ~80 % of it, more than Valhalla's sharing limit lets through.
    private val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")

    private fun recordedRoute(entry: JsonObject): Route =
        toRoute(lenientJson.decodeFromJsonElement(VTrip.serializer(), entry.getValue("trip")), "r", TravelMode.CAR) { "" }

    private val geisingen = recordedRoute(recorded)
    private val holzelfingen = recordedRoute(recorded.getValue("holzelfingen").jsonObject)
    private val loop = recordedRoute(recorded.getValue("loop").jsonObject)
    private val trochtelfingen = recordedRoute(recorded.getValue("trochtelfingen").jsonObject)

    private fun recordedSpot(name: String): ExcludedSpot {
        val s = recorded.getValue(name).jsonObject.getValue("exclude_locations").jsonArray[0].jsonObject
        return ExcludedSpot(
            s.getValue("lon").jsonPrimitive.double,
            s.getValue("lat").jsonPrimitive.double,
            s.getValue("heading").jsonPrimitive.int,
            s.getValue("heading_tolerance").jsonPrimitive.int,
        )
    }

    @Test
    fun `asks with the spots that were recorded`() {
        assertEquals(
            listOf("trochtelfingen", "loop", "holzelfingen").map(::recordedSpot),
            exclusionSpots(geisingen),
        )
    }

    @Test
    fun `offers the Holzelfinger Steige`() {
        val own = compare(Prepared(holzelfingen), Prepared(geisingen)).ownM
        assertTrue("own road $own m", own > 6_000 && own < 9_000)
        assertNull(rejection(Prepared(holzelfingen), listOf(Prepared(geisingen))))
    }

    @Test
    fun `drops the way that leaves the B 312 and comes back to almost the same spot`() {
        assertEquals(Rejection.DETOUR, rejection(Prepared(loop), listOf(Prepared(geisingen))))
    }

    @Test
    fun `picks the Holzelfinger Steige first, then the way over Trochtelfingen`() {
        val picked = pickAlternatives(listOf(geisingen), listOf(trochtelfingen, loop, holzelfingen))
        assertEquals(2, picked.size)
        assertTrue(picked[0] === holzelfingen && picked[1] === trochtelfingen)
        // the same as the web app finds: 52.1 min / 38.6 km, 61.1 min / 44.4 km
        assertTrue(abs(picked[0].timeS - 3123.2) < 1)
    }

    // ---- Münster Hbf → Schloss by bike (recorded) ----

    // Valhalla: one route, along the Promenade. Main roads: over the Ludgeristraße (1.2 km of its
    // own); quiet ways: along the Hafenstraße (0.8 km).
    private val muenster = fixtureJson("route/muenster-bicycle-alternatives.json")

    private fun bikeRoute(entry: JsonObject): Route =
        toRoute(lenientJson.decodeFromJsonElement(VTrip.serializer(), entry.getValue("trip")), "r", TravelMode.BIKE) { "" }

    private val muensterBest = bikeRoute(muenster)
    private val weighed = muenster.getValue("weighed").jsonArray.map { bikeRoute(it.jsonObject) }
    private val spotted = muenster.getValue("spots").jsonArray.map { bikeRoute(it.jsonObject) }

    @Test
    fun `weighs a bike trip twice more, along main roads and quiet ways`() {
        val recorded = muenster.getValue("weighed").jsonArray.map { w ->
            w.jsonObject.getValue("weights").jsonObject.mapValues { it.value.jsonPrimitive.double }
        }
        assertEquals(recorded, reweighed(TravelMode.BIKE))
        assertEquals(2, reweighed(TravelMode.WALK).size)
        assertEquals(emptyList<Map<String, Double>>(), reweighed(TravelMode.CAR))
        // who avoids busy roads isn't offered them, and has the quiet way already
        assertEquals(emptyList<Map<String, Double>>(), reweighed(TravelMode.BIKE, avoidBusyRoads = true))
    }

    @Test
    fun `asks with the bike spots that were recorded`() {
        val recorded = muenster.getValue("spots").jsonArray.map { e ->
            val s = e.jsonObject.getValue("exclude_locations").jsonArray[0].jsonObject
            ExcludedSpot(
                s.getValue("lon").jsonPrimitive.double,
                s.getValue("lat").jsonPrimitive.double,
                s.getValue("heading").jsonPrimitive.int,
                s.getValue("heading_tolerance").jsonPrimitive.int,
            )
        }
        assertEquals(recorded, exclusionSpots(muensterBest, mode = TravelMode.BIKE))
    }

    @Test
    fun `offers the way along main roads and the quiet one`() {
        val (mainRoads, quiet) = weighed
        val picked = pickAlternatives(listOf(muensterBest), spotted + quiet + mainRoads, TravelMode.BIKE)
        assertEquals(2, picked.size)
        assertTrue(picked[0] === mainRoads && picked[1] === quiet)
    }

    @Test
    fun `by the car's limits the quiet way would have too little road of its own`() {
        assertEquals(Rejection.SIMILAR, rejection(Prepared(weighed[1]), listOf(Prepared(muensterBest))))
    }
}
