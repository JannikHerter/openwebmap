package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.model.chosen
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.outing.OutingSettings
import java.time.Instant

/** Port of the trip parts of the web app's lib/url.test.ts, both ways (the phone makes and reads the links). */
class TripLinkTest {
    @Test
    fun `a bar in a stop's name stays with that stop when sharing a web trip again`() {
        // lib/url.test.ts checks the other direction. Only the spelling of spaces differs.
        val web = "https://owm.example/?dir=%3B7.000000%2C50.000000%3B8.000000%2C51.000000" +
            "&names=%7CA%257CB+%2B+%25257C%7CC+%26+D&nameEsc=1&mode=auto"
        val trip = directionsLinkIn(web)!!
        assertEquals(listOf(null, "A|B + %7C", "C & D"), trip.stops.map { it?.name })
        val link = directionsLink("https://owm.example", trip.stops, TravelMode.CAR, false, RouteOptions())
        assertEquals(web.replace("+", "%20"), link)
    }

    @Test
    fun `a rough destination stays marked when sharing directions again`() {
        val link = "https://owm.example/?dir=7,50;8,51&names=A|B&approx=1"
        val trip = directionsLinkIn(link)!!
        assertEquals(listOf(false, true), trip.stops.map { it?.approximate })
        val back = directionsLink("https://owm.example", trip.stops.reversed(), TravelMode.CAR, false, RouteOptions())
        assertEquals(listOf(true, false), directionsLinkIn(back)!!.stops.map { it?.approximate })
    }

    @Test
    fun `old links can have literal percent text or more bars than stops`() {
        fun read(names: String) = directionsLinkIn("https://owm.example/?dir=7,50;8,51&names=$names")!!.stops.map { it?.name }
        assertEquals(listOf("A%7C", "B"), read("A%257C|B"))
        assertEquals(listOf("A | B", "C"), read("A+%7C+B%7CC"))
        assertEquals(listOf("50.00000, 7.00000", "51.00000, 8.00000"), read("A|B|C"))
    }

    @Test
    fun `moped links ignore the old fuel-saving flag and leave it out when shared`() {
        val scooter = RouteOptions(vehicle = Vehicle.SCOOTER, eco = true)
        assertEquals(listOf("veh" to "scooter"), routeOptionParams(scooter, "auto"))
        assertFalse(routeOptionsFrom(mapOf("veh" to "scooter", "eco" to "1"), "auto", scooter).eco)
    }

    @Test
    fun `restores mode=transit with a departure or arrival time`() {
        val trip = directionsLinkIn(
            "https://owm.example/?dir=6.9583,50.9430;6.7942,51.2199&names=K%C3%B6ln%20Hbf|D%C3%BCsseldorf%20Hbf&mode=transit&at=2026-11-23T07:30:00.000Z&arrive=1",
        )!!
        assertEquals("transit", trip.mode)
        assertEquals(listOf("Köln Hbf", "Düsseldorf Hbf"), trip.stops.map { it?.name })
        assertEquals(Instant.parse("2026-11-23T07:30:00Z").toEpochMilli(), trip.timeMs)
        assertTrue(trip.arriveBy)
    }

    @Test
    fun `leaves now without a time, and ignores a broken one`() {
        assertNull(directionsLinkIn("https://x.example/?dir=6.95,50.94;6.79,51.22&mode=transit")!!.timeMs)
        val broken = directionsLinkIn("https://x.example/?dir=6.95,50.94;6.79,51.22&mode=transit&at=soon&arrive=1")!!
        assertNull(broken.timeMs)
        assertFalse(broken.arriveBy)
    }

    @Test
    fun `a wheelchair walk and a truck route keep their options`() {
        val walk = routeOptionParams(RouteOptions(wheelchair = true), "pedestrian")
        assertEquals(listOf("wc" to "1"), walk)
        assertTrue(routeOptionsFrom(walk.toMap(), "pedestrian", RouteOptions()).wheelchair)
        val truck = routeOptionParams(RouteOptions(vehicle = Vehicle.TRUCK, truckHeightM = 3.8, avoidTolls = true), "auto")
        assertEquals(mapOf("veh" to "truck", "th" to "3.8", "tw" to "18", "avoid" to "tolls"), truck.toMap())
        val back = routeOptionsFrom(truck.toMap(), "auto", RouteOptions())
        assertEquals(Vehicle.TRUCK, back.vehicle)
        assertEquals(3.8, back.truckHeightM)
        assertTrue(back.avoidTolls)
        assertFalse(back.avoidHighways)
    }

    @Test
    fun `only missing truck dimensions use the receiving truck`() {
        val mine = RouteOptions(vehicle = Vehicle.TRUCK, truckHeightM = 3.2, truckWeightT = 7.5)
        fun open(fields: String): RouteOptions {
            val trip = directionsLinkIn("https://owm.example/?dir=6,50;7,51&mode=auto&veh=truck$fields")!!
            return routeOptionsFrom(trip.params, trip.mode, mine)
        }
        assertEquals(mine, open(""))
        assertEquals(mine.copy(truckHeightM = 4.1), open("&th=4.1"))
        val height = open("&th=&tw=20")
        assertNull(height.truckHeightM)
        assertEquals("", routeOptionParams(height, "auto").toMap()["th"])
        val weight = open("&th=3.8&tw=90")
        assertNull(weight.truckWeightT)
        assertEquals("", routeOptionParams(weight, "auto").toMap()["tw"])
        assertEquals(mine.copy(truckHeightM = 3.8, truckWeightT = 20.0), open("&th=3.8&tw=20"))
    }

    @Test
    fun `a hike keeps its SAC limit, the default one stays out of the link`() {
        val hike = RouteOptions(walkType = WalkType.HIKE)
        assertEquals(listOf("walk" to "hike"), routeOptionParams(hike, "pedestrian"))
        val t4 = routeOptionParams(hike.copy(hikeDifficulty = 4), "pedestrian")
        assertEquals(listOf("walk" to "hike", "sac" to "4"), t4)
        val back = routeOptionsFrom(t4.toMap(), "pedestrian", RouteOptions())
        assertEquals(WalkType.HIKE, back.walkType)
        assertEquals(4, back.hikeDifficulty)
        // a walk, a bike link, nonsense: the defaults
        assertEquals(emptyList<Pair<String, String>>(), routeOptionParams(hike, "bicycle"))
        val nonsense = routeOptionsFrom(mapOf("walk" to "hike", "sac" to "9"), "pedestrian", RouteOptions())
        assertEquals(WalkType.HIKE, nonsense.walkType)
        assertEquals(3, nonsense.hikeDifficulty)
        // a plain walk leaves the device's own limit alone
        assertEquals(5, routeOptionsFrom(emptyMap(), "pedestrian", hike.copy(hikeDifficulty = 5)).hikeDifficulty)
        // a wheelchair route is never a hike
        assertEquals(listOf("wc" to "1"), routeOptionParams(hike.copy(wheelchair = true), "pedestrian"))
    }

    @Test
    fun `a transit link keeps park and ride`() {
        val p = routeOptionParams(RouteOptions(parkRide = true), "transit")
        assertEquals(listOf("pr" to "1"), p)
        assertTrue(routeOptionsFrom(p.toMap(), "transit", RouteOptions()).parkRide)
        assertEquals(OutingSettings(ApproachMode.PARK_RIDE), outingFrom(mapOf("outing" to "parkride"), "pedestrian"))
    }

    @Test
    fun `a regional transit link keeps its restriction when shared again`() {
        val trip = directionsLinkIn("https://openwebmap.org/?dir=6.9583,50.9430;6.7942,51.2199&mode=transit&reg=1")!!
        val options = routeOptionsFrom(trip.params, trip.mode, RouteOptions())
        val shared = directionsLink("https://owm.example", trip.stops, TravelMode.CAR, true, options)
        assertEquals("1", directionsLinkIn(shared)!!.params["reg"])
        // A plain transit link uses the default. Another mode leaves this device's choice alone.
        assertFalse(routeOptionsFrom(emptyMap(), "transit", options).regionalOnly)
        assertFalse(routeOptionsFrom(mapOf("reg" to "0"), "transit", options).regionalOnly)
        assertTrue(routeOptionsFrom(emptyMap(), "auto", options).regionalOnly)
        assertFalse(routeOptionsFrom(trip.params, "auto", RouteOptions()).regionalOnly)
        assertFalse("reg" in routeOptionParams(options, "auto").toMap())
    }

    @Test
    fun `a transit link keeps shared bikes and scooters`() {
        val p = routeOptionParams(RouteOptions(sharing = true, wheelchair = false), "transit")
        assertEquals(listOf("rent" to "1"), p)
        assertTrue(routeOptionsFrom(p.toMap(), "transit", RouteOptions()).sharing)
        // only for transit, and a transit link without it means none
        assertEquals(emptyList<Pair<String, String>>(), routeOptionParams(RouteOptions(sharing = true), "bicycle"))
        assertFalse(routeOptionsFrom(emptyMap(), "transit", RouteOptions(sharing = true)).sharing)
    }

    @Test
    fun `adds nothing for the defaults and ignores nonsense`() {
        assertEquals(emptyList<Pair<String, String>>(), routeOptionParams(RouteOptions(), "auto"))
        val o = routeOptionsFrom(mapOf("veh" to "tank", "th" to "99"), "auto", RouteOptions())
        assertEquals(Vehicle.CAR, o.vehicle)
        assertEquals(4.0, o.truckHeightM)
    }

    @Test
    fun `a link without options means the defaults, not this device's preferences`() {
        val mine = RouteOptions(vehicle = Vehicle.SCOOTER, avoidTolls = true, avoidFerries = true, evRangeKm = 0, bikeType = BikeType.ROAD)
        val car = routeOptionsFrom(mapOf("dir" to "1,2;3,4"), "auto", mine)
        assertEquals(Vehicle.CAR, car.vehicle)
        assertFalse(car.avoidTolls)
        assertFalse(car.avoidFerries)
        assertEquals(BikeType.CITY, routeOptionsFrom(emptyMap(), "bicycle", mine).bikeType)
        // what the trip's mode doesn't use stays this device's
        assertEquals(BikeType.ROAD, car.bikeType)
    }

    @Test
    fun `keeps 'route around planned closures'`() {
        val p = routeOptionParams(RouteOptions(avoidPlanned = true), "auto").toMap()
        assertEquals("planned", p["avoid"])
        assertTrue(routeOptionsFrom(p, "auto", RouteOptions()).avoidPlanned)
    }

    @Test
    fun `an empty start is the device's position, a link without a destination none`() {
        val trip = directionsLinkIn("https://x.example/?dir=,;6.7735,51.2277&mode=auto")!!
        assertNull(trip.stops.first())
        assertEquals(LngLat(6.7735, 51.2277), trip.stops.last()!!.lngLat)
        assertNull(directionsLinkIn("https://x.example/?dir=6.7735,51.2277;&mode=auto"))
        assertNull(directionsLinkIn("https://x.example/?place=6.95,50.94"))
    }

    @Test
    fun `an Outing keeps how it goes and its time, and a start of its own only when one was chosen`() {
        val schierke = Place("a", "Schierke", LngLat(10.663, 51.7656))
        val brocken = Place("b", "Brocken", LngLat(10.6157, 51.7991))
        val at = Instant.parse("2026-12-12T07:00:00Z").toEpochMilli()
        val car = directionsLink("https://x.example", listOf(schierke, brocken), TravelMode.WALK, false, RouteOptions(), at, outing = OutingSettings(ApproachMode.CAR))
        assertTrue("outing=car" in car && "at=" in car && "ofrom" !in car)
        val back = directionsLinkIn(car)!!
        assertEquals(OutingSettings(ApproachMode.CAR), outingFrom(back.params, back.mode))
        assertEquals(at, back.timeMs)
        // the web reads "parkride" (url.ts `outingFrom`), not the enum's "park_ride"
        val parkRide = directionsLink("https://x.example", listOf(schierke, brocken), TravelMode.WALK, false, RouteOptions(), at, outing = OutingSettings(ApproachMode.PARK_RIDE))
        assertTrue("outing=parkride" in parkRide)
        val parkRideBack = directionsLinkIn(parkRide)!!
        assertEquals(OutingSettings(ApproachMode.PARK_RIDE), outingFrom(parkRideBack.params, parkRideBack.mode))
        val hannover = Place("h", "Hannover", LngLat(9.7409, 52.3766))
        val from = directionsLinkIn(directionsLink("https://x.example", listOf(schierke, brocken), TravelMode.WALK, false, RouteOptions(), outing = OutingSettings(ApproachMode.TRANSIT, hannover)))!!
        val outing = outingFrom(from.params, from.mode)!!
        assertEquals(ApproachMode.TRANSIT, outing.approach)
        assertEquals("Hannover", outing.from?.name)
        assertEquals(9.7409, outing.from!!.lngLat.lon, 1e-6)
        // only for a walk or a ride
        assertNull(outingFrom(mapOf("outing" to "car"), "auto"))
        assertNull(outingFrom(mapOf("outing" to "boat"), "bicycle"))
    }

    @Test
    fun `a transit link keeps a bike along`() {
        val link = directionsLink("https://x.example", listOf(null, Place("b", "Bonn", LngLat(7.0982, 50.7323))), TravelMode.CAR, true, RouteOptions(bikeOnBoard = true))
        assertTrue("bikes=1" in link)
        val back = directionsLinkIn(link)!!
        assertTrue(routeOptionsFrom(back.params, back.mode, RouteOptions()).bikeOnBoard)
        assertFalse(routeOptionsFrom(mapOf("bikes" to "1"), "bicycle", RouteOptions()).bikeOnBoard)
    }

    @Test
    fun `sharing a web trip again keeps the power and credit with the right charging stop`() {
        val trip = directionsLinkIn(
            "https://x.example/?dir=6,51;7,51;8,51;9,51;10,51&chg=1%2C3&chgKw=%2Cndw%3A22.5&mode=auto&ev=250",
        )!!
        val options = routeOptionsFrom(trip.params, trip.mode, RouteOptions())
        val link = directionsLink("https://x.example", trip.stops, TravelMode.CAR, false, options)
        assertTrue(link, "&chg=1%2C3&chgKw=%2Cndw%3A22.5&" in link)
        val back = directionsLinkIn(link)!!
        assertEquals(listOf(null, null, null, Charger("ndw", 22.5), null), back.stops.map { it?.charger })
        assertEquals("amenity=charging_station", back.stops[1]?.category)
    }

    @Test
    fun `charger indices refer to the original trip and powers to the original chg list`() {
        val trip = directionsLinkIn(
            "https://x.example/?dir=;bad;8,51;9,51;10,51&chg=0,1,bad,3,2,4&chgKw=ndw:50,ndw:60,ndw:70,bnetza:200,ndw:11,ndw:90",
        )!!
        assertEquals(listOf(null, Charger("ndw", 11.0), Charger("bnetza", 200.0), null), trip.stops.map { it?.charger })
        val link = directionsLink("https://x.example", trip.stops, TravelMode.CAR, false, RouteOptions())
        assertTrue(link, "&chg=1%2C2&chgKw=ndw%3A11%2Cbnetza%3A200&" in link)
    }

    @Test
    fun `a missing or invalid rating keeps the stop without inventing a power or credit`() {
        for (rating in listOf("unknown:150", "ndw:10.9", "ndw:Infinity", "ndw:1e400", "ndw:50f", "150", "")) {
            val trip = directionsLinkIn("https://x.example/?dir=6,51;7,51;8,51;9,51&chg=1,2&chgKw=$rating")!!
            for (stop in trip.stops.slice(1..2)) {
                assertEquals("amenity=charging_station", stop?.category)
                assertNull(stop?.charger)
            }
            val link = directionsLink("https://x.example", trip.stops, TravelMode.CAR, false, RouteOptions())
            assertFalse(link, "chgKw" in link)
        }
    }

    @Test
    fun `charging stops keep being charging stations`() {
        val trip = directionsLinkIn("https://x.example/?dir=6.96,50.94;9.0,51.5;13.4,52.5&names=K|Ionity|B&chg=1&mode=auto&ev=250")!!
        assertEquals("amenity=charging_station", trip.stops[1]!!.category)
        assertNull(trip.stops[1]!!.charger)
        assertNull(trip.stops[0]!!.category)
        assertEquals(250, routeOptionsFrom(trip.params, trip.mode, RouteOptions()).evRangeKm)
    }

    @Test
    fun `an electric car's link keeps the charge its stops were planned with, or the usual one`() {
        fun options(params: Map<String, String>) =
            routeOptionsFrom(params, "auto", RouteOptions(evStartPct = 60)).let { it.evStartPct to it.evReservePct }
        assertEquals(45 to 10, options(mapOf("ev" to "250", "evs" to "45", "evr" to "10")))
        assertEquals(100 to 20, options(mapOf("ev" to "250")))
        assertEquals(100 to 20, options(mapOf("ev" to "250", "evs" to "0", "evr" to "abc")))
        val goal = Place("n2", "Berlin", LngLat(13.4, 52.5))
        val link = directionsLink("https://o.example", listOf(null, goal), TravelMode.CAR, false, RouteOptions(evRangeKm = 250, evStartPct = 45, evReservePct = 10), null)
        assertTrue(link, link.contains("ev=250&evs=45&evr=10"))
    }

    @Test
    fun `one's own car stays out of links, and someone else's link is about theirs`() {
        val leaf = OwnVehicle("v1", "Leaf", fuel = null, rangeKm = 240, batteryKwh = 39.0, plugs = setOf(EvPlug.CHADEMO))
        val mine = leaf.applyTo(RouteOptions(avoidTolls = true))
        assertEquals(leaf, listOf(leaf).chosen(mine, CarFuel.PETROL))
        val goal = Place("n2", "Berlin", LngLat(13.4, 52.5))
        val link = directionsLink("https://o.example", listOf(null, goal), TravelMode.CAR, false, mine, null)
        assertTrue(link, link.endsWith("&mode=auto&ev=240&avoid=tolls"))
        // one's own trip again keeps the car
        assertEquals(mine, routeOptionsFrom(mapOf("ev" to "240", "avoid" to "tolls"), "auto", mine))
        val theirs = routeOptionsFrom(mapOf("ev" to "400"), "auto", mine)
        assertEquals(RouteOptions(evRangeKm = 400), theirs)
        assertNull(listOf(leaf).chosen(theirs, CarFuel.PETROL))
        // a truck or a petrol car says nothing about a battery
        val camper = OwnVehicle("v2", "Camper", Vehicle.TRUCK, heightM = 3.1, weightT = 3.5).applyTo(mine)
        assertEquals(listOf(3.1, 3.5, 0.0), listOf(camper.truckHeightM, camper.truckWeightT, camper.evBatteryKwh))
        // the link of its trip has no range either: it is still ours
        assertEquals("v2", routeOptionsFrom(routeOptionParams(camper, "auto").toMap(), "auto", camper).ownVehicle)
        assertFalse(OwnVehicle("v3", "Golf", fuel = CarFuel.DIESEL).applyTo(mine).electric)
    }

    @Test
    fun `makes links the web app and the phone read the same trip from`() {
        val dom = Place("w1", "Kölner Dom", LngLat(6.9583, 50.9413), osmType = "way", osmId = 1)
        val ionity = Place("c1", "Ionity", LngLat(9.0, 51.5), category = "amenity=charging_station")
        val berlin = Place("n2", "Berlin & Co", LngLat(13.4, 52.5))
        val at = Instant.parse("2026-12-24T08:00:00Z").toEpochMilli()
        val link = directionsLink("https://owm.example/", listOf(null, dom, ionity, berlin), TravelMode.CAR, transit = false, RouteOptions(evRangeKm = 300), at)
        assertEquals(
            "https://owm.example/?dir=%3B6.958300%2C50.941300%3B9.000000%2C51.500000%3B13.400000%2C52.500000" +
                "&names=%7CK%C3%B6lner%20Dom%7CIonity%7CBerlin%20%26%20Co&chg=2&mode=auto&ev=300&at=2026-12-24T08%3A00%3A00Z",
            link,
        )
        val back = directionsLinkIn(link)!!
        assertEquals(listOf(null, "Kölner Dom", "Ionity", "Berlin & Co"), back.stops.map { it?.name })
        assertEquals("amenity=charging_station", back.stops[2]!!.category)
        assertEquals(at, back.timeMs)
        assertEquals(300, routeOptionsFrom(back.params, back.mode, RouteOptions()).evRangeKm)
        // how long to stay, and the times there (older versions ignore them)
        val visit = Visit(stayMin = 45, leaveAfter = at)
        val stay = directionsLink("https://o.example", listOf(null, dom.copy(visit = visit), berlin), TravelMode.CAR, false, RouteOptions())
        assertTrue(stay, stay.contains("&stay=1-45&after=1-2026-12-24T08%3A00Z&mode=auto"))
        assertEquals(listOf(null, visit, null), directionsLinkIn(stay)!!.stops.map { it?.visit })
        // a walk has no time; public transport has its mode
        assertEquals("pedestrian", directionsLinkIn(directionsLink("https://o.example", listOf(dom, berlin), TravelMode.WALK, false, RouteOptions(), at))!!.mode)
        assertFalse(directionsLink("https://o.example", listOf(dom, berlin), TravelMode.WALK, false, RouteOptions(), at).contains("at="))
        assertTrue(directionsLink("https://o.example", listOf(dom, berlin), TravelMode.WALK, true, RouteOptions(), at, arriveBy = true).endsWith("mode=transit&at=2026-12-24T08%3A00%3A00Z&arrive=1"))
    }
}
