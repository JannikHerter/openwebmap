package org.openwebmap.app.core.api

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.Request
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok

/**
 * Search: the merging of local and far results (a port of the web app's
 * search/photon.test.ts) and the client against recorded answers of the geocoder.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class GeocoderTest {
    private fun place(id: String, name: String, kind: String) = Place(id = id, name = name, kind = kind, lngLat = LngLat(0.0, 0.0))

    private fun at(
        id: String,
        name: String,
        lon: Double,
        lat: Double,
        category: String? = null,
        wikidata: String? = null,
        kind: String = "house",
        address: String = id,
    ) = Place(
        id = id,
        name = name,
        kind = kind,
        lngLat = LngLat(lon, lat),
        address = address,
        category = category,
        tags = wikidata?.let { mapOf("wikidata" to it) } ?: emptyMap(),
    )

    private val cologne = SearchView(LngLat(6.9583, 50.9413), 10.0)
    private fun ids(places: List<Place>) = places.map { it.id }

    // ---- mergeResults (search bias) ----

    // Berlin, typing "Amsterdam": the biased query only returns local streets
    private val streets = listOf(
        place("W1", "Amsterdamer Straße", "street"),
        place("W2", "Amsterdamer Straße", "street"),
        place("W3", "Amsterdamer Straße", "street"),
    )
    private val amsterdams = listOf(
        place("R1", "Amsterdam", "city"),
        place("R2", "Amsterdam", "city"),
        place("N3", "Amsterdam Airport Schiphol", "house"),
    )

    @Test
    fun `puts the exact city match first and keeps the local results`() {
        val merged = mergeResults(streets, amsterdams, "Amsterdam", 8)
        assertEquals("Amsterdam", merged[0].name)
        // local results are kept (identical-looking ones merged into one)
        assertEquals(1, merged.count { it.name == "Amsterdamer Straße" })
        // non-settlement, non-exact global results (airport) are not mixed in
        assertFalse(merged.any { it.id == "N3" })
    }

    @Test
    fun `ignores case and accents, dedupes, respects the limit`() {
        val merged = mergeResults(listOf(place("R1", "Köln", "city")), listOf(place("R1", "Köln", "city")), "koln", 8)
        assertEquals(1, merged.size)
        assertEquals(2, mergeResults(streets, amsterdams, "amsterdam", 2).size)
    }

    @Test
    fun `merges results that look identical, a city as node and as boundary`() {
        val a = place("N1", "Amsterdam", "city").copy(address = "North Holland, Netherlands")
        val b = place("R1", "Amsterdam", "city").copy(address = "North Holland, Netherlands")
        assertEquals(listOf("N1"), ids(mergeResults(emptyList(), listOf(a, b), "Amsterdam", 8)))
    }

    @Test
    fun `uses the town node for a municipality without losing its extent or a namesake station`() {
        val area = at("R958128", "Oberstdorf", 10.3119292, 47.3708539, "boundary=administrative", kind = "city")
            .copy(country = "de", bbox = listOf(10.0829025, 47.2701114, 10.3892998, 47.4715831))
        val town = at("N1580312096", area.name, 10.2774409, 47.4104347, "place=town", kind = "district")
            .copy(country = "de", osmType = "node")
        val station = at("N2878674660", area.name, 10.27825, 47.4112728, "railway=station")
            .copy(country = "de", osmType = "node")
        val expected = listOf(area.copy(lngLat = town.lngLat), station)
        assertEquals(expected, mergeResults(listOf(station, town), listOf(area, town), area.name, 8))
        assertEquals(expected, mergeResults(listOf(town, station, area), emptyList(), area.name, 8))
        for (local in listOf(
            listOf(station),
            listOf(town.copy(country = "at")),
            listOf(town.copy(city = "Another town")),
            listOf(town.copy(lngLat = LngLat(11.0, 48.0))),
            listOf(town, town.copy(id = "N2", address = "Elsewhere")),
        )) {
            assertEquals(listOf(area) + local, mergeResults(local, listOf(area), area.name, 8))
        }
    }

    @Test
    fun `puts a city whose municipality has no type of Photon's before the villages of its name`() {
        // Toruń, as the geocoder answers in Warszawa: the municipality (1) and the city's own area (2), the village (3)
        fun at(id: Long, tag: String, type: String, lon: Double, lat: Double, extent: List<Double>? = null): Place {
            val (key, value) = tag.split("=")
            val properties = PhotonProperties(
                osm_type = "R", osm_id = id, osm_key = key, osm_value = value, countrycode = "PL", type = type, name = "Toruń", extent = extent,
            )
            return placeFromPhoton(PhotonFeature(PhotonGeometry(listOf(lon, lat)), properties), "en")!!
        }
        val extent = listOf(18.4606656, 53.0658981, 18.7422299, 52.9630691)
        val city = at(1, "boundary=administrative", "other", 18.5965831, 53.0145361, extent)
        val area = at(2, "place=city", "city", 18.6048094, 53.0102721, extent)
        val village = at(3, "place=village", "city", 23.1326053, 51.0949792).copy(address = "Chełm")
        val merged = mergeResults(listOf(area, village), listOf(city, village), "Toruń", 8)
        // the city once, at its middle and not its area's
        assertEquals(listOf(city.copy(lngLat = area.lngLat), village), merged)
        assertEquals(city, mergeResults(emptyList(), listOf(city, village), "toru", 8).first())
        assertEquals(city, firstSettlement(listOf(city, village)))
        // … the town's node before its area
        val node = area.copy(id = "N4", osmType = "node", osmId = 4, lngLat = LngLat(18.6, 53.01))
        assertEquals(node.lngLat, mergeResults(listOf(area, node), listOf(city), "Toruń", 8).first().lngLat)
        // … but no other kind of boundary
        val park = at(5, "boundary=protected_area", "other", 18.6, 53.0, extent)
        assertEquals(village, mergeResults(emptyList(), listOf(park, village), "Toruń", 8).first())
    }

    @Test
    fun `puts a city that Photon calls a district before the province of its name`() {
        // Konya: the node of the city, whose municipality is called otherwise
        val city = place("N1", "Konya", "district").copy(category = "place=city", address = "Karatay")
        val province = place("R2", "Konya", "state").copy(category = "place=province")
        fun order(vararg global: Place) = ids(mergeResults(listOf(place("N3", "Konya", "house").copy(address = "Ankara")), global.toList(), "Konya", 8))
        assertEquals(listOf("N1", "R2", "N3"), order(city, province))
        // … but not any district
        assertEquals("R2", order(city.copy(category = "place=village"), province).first())
    }

    @Test
    fun `keeps a county before the much smaller village of its name in it`() {
        // Doubs: the geocoder has the département first, a village on the same river second
        val county = place("R1", "Doubs", "county").copy(lngLat = LngLat(6.4, 47.1), bbox = listOf(5.7, 46.5, 7.1, 47.6))
        val village = place("R2", "Doubs", "city").copy(category = "place=village", address = "Doubs", lngLat = LngLat(6.35, 46.93))
        fun order(vararg global: Place) = ids(mergeResults(emptyList(), global.toList(), "Doubs", 8))
        assertEquals(listOf("R1", "R2"), order(county, village))
        // … but not before a town: Nuoro, whose province the geocoder has first
        assertEquals("R2", order(county, village.copy(category = "place=town")).first())
        // … the geocoder decides, and a village elsewhere is no part of the county
        assertEquals("R2", order(village, county).first())
        assertEquals("R2", order(county, village.copy(lngLat = LngLat(2.3, 48.9))).first())
    }

    @Test
    fun `trusts the global ranking for cities even when the localized name differs`() {
        // en: "München" → Munich (city) first, villages named München are type district
        val global = listOf(place("R1", "Munich", "city"), place("R2", "München", "district"), place("R3", "München", "district"))
        val merged = mergeResults(listOf(place("W1", "Münchener Straße", "street")), global, "München", 8)
        assertEquals(listOf("R1", "W1"), ids(merged).take(2))
    }

    @Test
    fun `never lets a far-away street with the same name jump ahead of local results`() {
        val merged = mergeResults(listOf(place("W1", "Hauptstraße", "street")), listOf(place("W2", "Hauptstraße", "street")), "Hauptstraße", 8)
        assertEquals("W1", merged[0].id)
    }

    @Test
    fun `does not disturb purely local searches`() {
        val local = listOf(place("N1", "Bahnhofstraße 1", "house"), place("N2", "Bahnhofstraße", "street"))
        assertEquals("N1", mergeResults(local, listOf(place("W9", "Bahnhofstraße", "street")), "Bahnhofstraße 1", 8)[0].id)
    }

    @Test
    fun `puts a well-known place of that name before local namesakes`() {
        val famous = at("W518071791", "Brandenburger Tor", 0.0, 0.0, "tourism=attraction", "Q82425", address = "Berlin")
        val street = at("W5", "Brandenburger Tor", 0.0, 0.0, "highway=residential", kind = "street", address = "Hürtgenwald")
        // ~200 km from the view
        val restaurant = at("N6", "Brandenburger Tor", 9.25, 51.99, "amenity=restaurant", address = "Bad Pyrmont")
        val view = SearchView(LngLat(6.96, 50.94), 10.0)
        assertEquals(
            listOf("W518071791", "W5", "N6"),
            ids(mergeResults(listOf(street, restaurant), listOf(famous), "Brandenburger Tor", 8, view)),
        )
        // looking at Potsdam's own gate (also on Wikidata): the local results stay first
        val potsdam = famous.copy(id = "W7", address = "Potsdam", tags = mapOf("wikidata" to "Q1"))
        assertEquals(
            listOf("W7", "W5", "W518071791"),
            ids(mergeResults(listOf(potsdam, street), listOf(famous), "Brandenburger Tor", 8)),
        )
    }

    @Test
    fun `does not put a far-away station of a generic name above the local one`() {
        fun station(id: String, city: String) =
            place(id, "Hauptbahnhof", "house").copy(category = "building=train_station", address = city, tags = mapOf("wikidata" to "Q$id"))
        val local = listOf(station("1", "Solingen"), station("2", "Bonn").copy(tags = emptyMap()))
        val merged = mergeResults(local, listOf(station("9", "Halle (Saale)")), "Hauptbahnhof", 8)
        assertEquals("Solingen", merged[0].address)
        assertEquals(2, merged.indexOfFirst { it.address == "Halle (Saale)" })
    }

    @Test
    fun `keeps the stadium on the city map when neither name uses the spelling typed`() {
        val arena = at("ams", "Johan Cruijff ArenA", 4.943, 52.314, "leisure=stadium", "Q1")
        val estadi = at("bcn", "Estadi Johan Cruyff", 2.05, 41.374, "leisure=stadium", "Q2")
        fun result(q: String, radiusKm: Double = 10.0) = ids(
            mergeResults(listOf(arena), listOf(estadi, arena), q, 8, SearchView(LngLat(4.895, 52.37), radiusKm)),
        )
        assertEquals(listOf("ams", "bcn"), result("Johan Cruyff Arena"))
        assertEquals("bcn", result("Estadi Johan Cruyff").first())
        assertEquals("bcn", result("Johan Cruyff Arena", 160.0).first())
    }

    @Test
    fun `keeps the belfry before a distant replica named for the tower and its town`() {
        val view = SearchView(LngLat(3.225, 51.212), 10.0)
        val tower = at("tower", "Belfry", 3.225, 51.208, "man_made=tower", "Q1").copy(localName = "Belfort", city = "Bruges")
        val model = at("model", "Belfort Brugge", 4.339, 50.894, "building=miniature")
        val native = listOf(tower.copy(name = "Belfort", city = "Brugge"), model)
        fun result(global: List<Place>, own: List<Place>) = ids(
            mergeResults(listOf(tower, model), global, "belfort brugge", 8, view, own),
        )
        assertEquals(listOf("tower", "model"), result(listOf(model, tower), native))
        assertEquals(listOf("tower", "model"), result(emptyList(), emptyList()))
    }

    @Test
    fun `keeps a landmark mapped as a street when both searches put it first`() {
        val view = SearchView(LngLat(4.301, 52.07), 10.0)
        val court = at("court", "Binnenhof", 4.312, 52.079, "highway=construction", "Q1", kind = "street")
        val station = at("station", "Binnenhof", 4.536, 51.96, "railway=station", "Q2")
        val local = listOf(court, station)
        fun result(global: List<Place>) = ids(mergeResults(local, global, "Binnenhof", 8, view, local))
        assertEquals(listOf("court", "station"), result(local))
        assertEquals(listOf("court", "station"), result(emptyList()))
        assertEquals("station", result(listOf(station, court)).first())
    }

    @Test
    fun `keeps a distant match when the local name differs by a qualifier or a number`() {
        val view = SearchView(LngLat(-0.13, 51.51), 10.0)
        val here = at("west", "Olympic Park West", -0.14, 51.515, "leisure=park", "Q1")
        for (q in listOf("Olympic Village", "Olympic Park East", "Olympic Park West 2")) {
            val away = at("park", q, 2.35, 48.86, "leisure=park")
            assertEquals(away, mergeResults(listOf(here, away), listOf(away), q, 8, view).first())
        }
    }

    @Test
    fun `near Cologne, Zoo is Cologne's zoo, not a far district called Zoo`() {
        val biased = listOf(
            at("bridge", "Zoobrücke", 6.976, 50.954, "man_made=bridge", "Q1"),
            at("tickets", "Zoo-Tickets", 6.973, 50.958, "shop=ticket"),
            at("road", "Zoobrücke", 6.98, 50.951, "highway=trunk"),
            at("zoo", "Kölner Zoo", 6.977, 50.961, "tourism=zoo", "Q2"),
        )
        val global = listOf(at("hannover", "Zoo", 9.77, 52.39, "boundary=administrative", "Q3", kind = "district"))
        val merged = ids(mergeResults(biased, global, "Zoo", 8, cologne))
        assertEquals("zoo", merged[0])
        assertTrue(merged.indexOf("hannover") > merged.indexOf("bridge"))
    }

    @Test
    fun `near Cologne, Hauptbahnhof is Köln Hauptbahnhof`() {
        val biased = listOf(
            at("koeln", "Köln Hauptbahnhof", 6.959, 50.943, "railway=station", "Q4"),
            at("bonn", "Hauptbahnhof", 7.097, 50.732, "railway=tram_stop"),
        )
        val global = listOf(at("halle", "Hauptbahnhof", 11.98, 51.48, "historic=railway_station", "Q5"))
        assertEquals("koeln", mergeResults(biased, global, "Hauptbahnhof", 8, cologne)[0].id)
    }

    @Test
    fun `near Amsterdam, Albert Heijn is the shop round the corner`() {
        val amsterdam = SearchView(LngLat(4.9, 52.37), 10.0)
        val biased = listOf(at("ams", "Albert Heijn", 4.904, 52.369, "shop=supermarket"))
        val global = listOf(at("heerlen", "Albert Heijn", 5.97, 50.886, "shop=supermarket", "Q6"))
        assertEquals("ams", mergeResults(biased, global, "Albert Heijn", 8, amsterdam)[0].id)
    }

    @Test
    fun `in the country, what is called so comes before what only begins so or is far away`() {
        // real answers (trimmed) for the map near Riedlingen, zoomed in
        val view = SearchView(LngLat(9.47, 48.15), 10.0)
        fun first(q: String, biased: List<Place>, global: List<Place>) = mergeResults(biased, global, q, 8, view)[0].id
        val doctor = at("ehingen", "HNO-Arzt Ehingen", 9.725, 48.283, "amenity=doctors")
        val hnojne = at("hnojne", "Hnojné", 22.07, 48.78, "place=cadastral_community", "Q670013")
        assertEquals("ehingen", first("hno", listOf(doctor, hnojne), listOf(hnojne)))
        // nothing around is called so: the landmark being typed
        assertEquals("hnojne", first("hnoj", listOf(doctor, hnojne), listOf(hnojne)))

        val office = at("office", "AOK Biberach KundenCenter Riedlingen", 9.475, 48.156, "office=insurance")
        val far = at("far", "AOK", 8.1, 49.55, "building=yes", "Q2632331")
        assertEquals("office", first("aok", listOf(office, far), listOf(far)))
        // … unless the geocoder knows it to be what is meant
        assertEquals("far", first("aok", listOf(far, office), listOf(far)))

        val inspection = at("inspection", "TÜV Süd", 9.48, 48.15, "amenity=vehicle_inspection")
        val tuv = at("tuv", "Tuv", 9.9, 60.9, "place=village", kind = "city")
        assertEquals("inspection", first("tüv", listOf(inspection, tuv), listOf(far, tuv)))
        assertEquals("tuv", first("tuv", listOf(inspection, tuv), listOf(far, tuv)))
    }

    @Test
    fun `a kind of place is the ones around, not the best known one anywhere`() {
        val view = SearchView(LngLat(9.47, 48.15), 10.0)
        fun ids(
            q: String,
            biased: List<Place>,
            global: List<Place>,
            native: List<Place> = emptyList(),
            airports: List<Place> = emptyList(),
            kind: Boolean = true,
        ) = mergeResults(biased, global, q, 8, view, native, airports, kind = kind).map { it.id }

        // called "Krankenhaus Moabit" once
        val moabit = at("moabit", "Gesundheits- und Sozialzentrum Moabit", 13.35, 52.53, "landuse=commercial", "Q1")
        val hospital = at("hospital", "SRH Krankenhaus Sigmaringen", 9.22, 48.09, "amenity=hospital")
        assertEquals(listOf("hospital"), ids("krankenhaus", listOf(hospital), listOf(moabit)))
        assertEquals("moabit", ids("krankenhaus", listOf(hospital), listOf(moabit), kind = false)[0])

        // a suburb called just so, while only streets around are
        val street = at("street", "Hastane Caddesi", 9.9, 48.3, "highway=secondary")
        val suburb = at("suburb", "Hastane", 36.32, 41.29, "place=suburb", "Q1", kind = "district")
        assertEquals(listOf("street", "suburb"), ids("hastane", listOf(street), listOf(suburb), native = listOf(suburb)))

        // … also when the geocoder's list for here has both
        assertEquals(listOf("street", "suburb"), ids("hastane", listOf(street, suburb), listOf(suburb)))
        assertEquals("suburb", ids("hastane", listOf(street, suburb), listOf(suburb), kind = false)[0])
        // … and what is around comes first even when it isn't called so and only a stop
        val stop = at("stop", "Museumsplatz", 9.48, 48.15, "highway=bus_stop")
        val paris = at("paris", "Museum des Louvre", 2.34, 48.86, "tourism=museum", "Q1")
        assertEquals(listOf("stop", "paris"), ids("museum", listOf(stop, paris), emptyList()))
        // … wherever it comes from: the one called just so 25 km away, a chain's stores
        val biberach = at("biberach", "Museum", 9.79, 48.1, "tourism=museum", "Q1")
        assertEquals(listOf("biberach", "paris"), ids("museum", listOf(paris), listOf(biberach)))
        val own = chainPlace("own", "Petrol", 9.7, 48.2, "amenity=fuel", address = "own")
        val chain = listOf(
            chainPlace("km50", "Petrol", 10.1, 48.3, "amenity=fuel", "Petrol", address = "km50"),
            chainPlace("km120", "Petrol", 11.1, 48.15, "amenity=fuel", "Petrol", address = "km120"),
        )
        fun petrol(kind: Boolean) =
            mergeResults(listOf(own), emptyList(), "petrol", 8, view, brand = chain, kind = kind).map { it.id }
        assertEquals(listOf("km50", "own", "km120"), petrol(true))
        assertEquals(listOf("km50", "km120", "own"), petrol(false))
        // the geocoder's order stays: it knows which ones are of the kind, whatever they are called
        val churches = listOf(
            at("lukas", "Lukaskirche", 9.6, 48.2, "amenity=place_of_worship"),
            at("busStop", "Kirche", 9.48, 48.15, "highway=bus_stop"),
        )
        assertEquals(listOf("lukas", "busStop"), ids("kirche", churches, emptyList()))
        assertEquals(listOf("busStop", "lukas"), ids("kirche", churches, emptyList(), kind = false))

        // an airport is one of them as well: the search for airports knows no position
        val heathrow = at("heathrow", "Flughafen Heathrow", -0.45, 51.47, "aeroway=aerodrome", "Q1")
        val field = at("field", "Flugplatz Mengen", 9.37, 48.05, "aeroway=aerodrome", "Q1")
        val far = listOf(heathrow)
        assertEquals(listOf("field"), ids("flughafen", listOf(field), far, airports = far))
        assertEquals("heathrow", ids("flughafen", listOf(field), far, airports = far, kind = false)[0])
        val here = listOf(at("here", "Flughafen Riedlingen", 9.48, 48.15, "aeroway=aerodrome", "Q1"))
        assertEquals("here", ids("flughafen", listOf(field), here, airports = here)[0])
        // … not the best known one in the view before the next one
        val next = at("next", "Segelflugplatz", 9.47, 48.156, "aeroway=aerodrome")
        assertEquals(listOf("next", "here"), ids("flughafen", listOf(next) + here, emptyList(), airports = here))
        // … once, not as its terminal too; a terminal whose airport isn't found stays
        val terminal = at("terminal", "Terminal", 9.39, 48.06, "aeroway=terminal")
        assertEquals(listOf("field"), ids("flughafen", listOf(terminal, field), emptyList()))
        assertEquals(listOf("terminal", "here"), ids("flughafen", listOf(terminal) + here, emptyList()))
        // … also when only the search for airports has it
        assertEquals(listOf("field"), ids("flughafen", listOf(terminal), emptyList(), airports = listOf(field)))
        assertTrue("terminal" in ids("flughafen", listOf(terminal, field), emptyList(), kind = false))

        // a well-known one in the view leads only if the geocoder has it first
        val louvre = at("louvre", "Museum des Louvre", 2.34, 48.86, "tourism=museum", "Q1")
        val inView = at("inView", "Museum Schöne Stiege", 9.47, 48.156, "tourism=museum", "Q1")
        val other = at("other", "Museum Biberach", 9.79, 48.1, "tourism=museum")
        assertEquals(listOf("other", "inView"), ids("museum", listOf(other, inView), listOf(inView, louvre)))
        assertEquals("inView", ids("museum", listOf(other, inView), listOf(inView), kind = false)[0])

        // a town of just that name is second, the word means both
        val fountain = at("fountain", "Çeşme", 9.48, 48.15, "amenity=fountain")
        val cesme = at("town", "Çeşme", 26.31, 38.32, "place=town", kind = "city")
        assertEquals(listOf("fountain", "town"), ids("çeşme", listOf(fountain), listOf(cesme)))
        // (also when the search for it anywhere fails)
        val known = cesme.copy(tags = mapOf("wikidata" to "Q1"))
        assertEquals(listOf("fountain", "town"), ids("çeşme", listOf(known, fountain), emptyList()))
        val both = listOf(at("spring", "Çeşme", 9.79, 48.1, "amenity=fountain"), known)
        assertEquals(listOf("spring", "town"), ids("çeşme", both, emptyList(), native = both))
        assertEquals(listOf("town"), ids("çeşme", emptyList(), listOf(known)))
        // … also one 40 km away that the geocoder has first around the map
        val burg = at("burg", "Burg", 9.47, 48.55, "place=town", kind = "city")
        val castle = at("castle", "Burg Derneck", 9.4, 48.33, "historic=castle")
        for (global in listOf(listOf(burg), listOf(castle), emptyList())) {
            assertEquals(listOf("castle", "burg"), ids("burg", listOf(burg, castle), global))
        }
        val abroad = listOf(burg.copy(country = "be"))
        for (global in listOf(abroad, emptyList())) {
            assertEquals(listOf("castle", "burg"), ids("burg", abroad + castle.copy(country = "nl"), global))
        }
        assertEquals(listOf("burg"), ids("burg", abroad, emptyList()))
        // … but not one the geocoder has after others
        val stade = at("stade", "Stade", 26.31, 38.32, "place=town", kind = "city")
        val stadium = listOf(at("stadium", "Stade Lucien Desprats", 9.48, 48.2, "leisure=stadium"))
        val france = at("france", "Stade de France", 2.36, 48.92, "leisure=stadium", "Q1")
        val pitch = at("pitch", "Stade municipal", 9.6, 48.2, "leisure=pitch")
        assertEquals(listOf("stadium", "pitch", "stade"), ids("stade", stadium + pitch, listOf(france, stade)))
        assertEquals(listOf("stadium", "stade", "pitch"), ids("stade", stadium + pitch, listOf(stade, france)))
        // … nor one in another country: Stade in Germany, for a map of France
        fun second(country: String) =
            ids("stade", stadium.map { it.copy(country = country) } + pitch, listOf(stade.copy(country = "de")))[1]
        assertEquals(listOf("pitch", "stade"), listOf(second("fr"), second("de")))
        // … nor one only 64 km away that the geocoder has after others
        val nearTown = at("nearTown", "Radnice", 9.47, 48.6, "place=town", kind = "city")
        assertEquals("stadium", ids("radnice", stadium, listOf(france, nearTown))[0])
        // … nor a village, which Photon calls a "city" too, or a municipality, before the pool there
        val pool = at("pool", "Piscina comunale", 9.48, 48.15, "leisure=swimming_pool")
        for (category in listOf("place=village", "boundary=administrative")) {
            val both = listOf(pool, at("village", "Piscina", 9.47, 48.156, category, "Q1", kind = "city"))
            assertEquals(listOf("pool", "village"), ids("piscina", both, both))
        }
        val piscina = listOf(pool, at("piscina", "Piscina", 9.47, 48.156, "place=town", kind = "city"))
        assertEquals("piscina", ids("piscina", piscina, piscina)[0])
        val church = at("church", "Heilig-Kreuz-Kirche", 9.48, 48.15, "amenity=place_of_worship")
        val kirchen = at("town", "Kirchen (Sieg)", 7.88, 50.81, "place=town", kind = "city")
        assertEquals(listOf("church", "town"), ids("kirche", listOf(church), listOf(kirchen)))

        // nothing else is called so: still found
        assertEquals(listOf("suburb"), ids("hastane", emptyList(), listOf(suburb)))
    }

    @Test
    fun `in the country, a word every town has is the next one, a word of a sight's name the sight`() {
        val view = SearchView(LngLat(9.47, 48.15), 10.0)
        fun first(q: String, biased: List<Place>, global: List<Place>, native: List<Place> = emptyList()) =
            mergeResults(biased, global, q, 8, view, native)[0].id
        val near = at("saulgau", "Kino Saulgau", 9.5, 48.01, "amenity=cinema")
        val berlin = at("berlin", "Kino International", 13.42, 52.52, "amenity=cinema", "Q315578")
        assertEquals("saulgau", first("kino", listOf(near), listOf(berlin)))
        assertEquals("saulgau", first("kino", listOf(near, berlin), listOf(berlin)))
        // … unless the geocoder knows it to be what is meant, or it is called just that in its language
        assertEquals("berlin", first("kino", listOf(berlin, near), listOf(berlin)))
        assertEquals("berlin", first("kino", listOf(near), listOf(berlin), listOf(berlin.copy(name = "Kino"))))

        // no reason to put another far one first
        val company = at("company", "SAP SE", 8.64, 49.29, "office=company", "Q552581")
        val farm = at("farm", "Sap", 12.6, 49.6, "place=farm")
        val dealer = at("dealer", "SAP Partner", 9.9, 48.4, "office=it")
        assertEquals("company", first("sap", listOf(farm, dealer), listOf(company)))
        // … nor a street, or what isn't called so at all
        val street = at("street", "SAP-Allee", 9.48, 48.15, "highway=residential")
        assertEquals("company", first("sap", listOf(street, dealer), listOf(company)))
        val mill = at("mill", "Sappi", 9.75, 48.28, "man_made=works")
        val parking = at("parking", "SAP Parkplatz", 9.9, 48.4, "amenity=parking")
        assertEquals("company", first("sap", listOf(mill, parking), listOf(company)))
        val centre = at("centre", "Congress Center", 10.0, 48.4, "amenity=conference_centre", "Q1")
        val arts = at("arts", "Congress", 16.3, 48.2, "amenity=arts_centre", "Q2")
        assertEquals("centre", first("congress", listOf(centre), listOf(centre, arts)))

        val optician = at("optician", "Eiffel Optic", 9.9, 48.4, "shop=optician")
        val tower = at("tower", "Eiffel Tower", 2.294, 48.858, "man_made=tower", "Q243")
        assertEquals("tower", first("eiffel", listOf(optician), listOf(tower)))
    }

    @Test
    fun `finds a landmark by its own-language name when the UI language names it otherwise`() {
        val cathedral = at("W4532022", "Cologne Cathedral", 6.958, 50.941, "amenity=place_of_worship", "Q4176")
        val ticket = at("N1", "Kölner Dom - Zentralkasse", 6.958, 50.942, "shop=ticket")
        val native = listOf(cathedral.copy(name = "Kölner Dom"))
        val merged = mergeResults(listOf(ticket, cathedral), listOf(cathedral), "Kölner Dom", 8, cologne, native)
        assertEquals("W4532022", merged[0].id)
        // as the UI names it
        assertEquals("Cologne Cathedral", merged[0].name)
    }

    @Test
    fun `puts the local Hauptbahnhof before a far one of the same rank`() {
        val halle = place("h", "Halle (Saale) Hauptbahnhof", "station").copy(lngLat = LngLat(11.98, 51.48))
        val koeln = place("k", "Köln Hauptbahnhof", "station").copy(lngLat = LngLat(6.958, 50.943))
        val merged = mergeResults(listOf(halle, koeln), listOf(halle), "Hauptbahnhof", 8, SearchView(LngLat(6.95, 50.94), 20.0))
        assertEquals("k", merged[0].id)
    }

    // ---- station names ----

    @Test
    fun `expands the usual abbreviations of station names`() {
        assertEquals("Köln Hauptbahnhof", expandAbbreviations("Köln Hbf"))
        assertEquals("Utrecht Centraal", expandAbbreviations("Utrecht CS"))
        assertEquals("Bahnhof Siegburg", expandAbbreviations("Bf. Siegburg"))
        assertEquals("Hbfstraße", expandAbbreviations("Hbfstraße"))
        assertEquals("Bonn Hauptbahnhof", expandAbbreviations("Bonn hbf."))
        assertEquals("Bahnhof Zoo", expandAbbreviations("Bhf Zoo"))
        // "cs" in lower case is no station
        assertEquals("cs go", expandAbbreviations("cs go"))
    }

    @Test
    fun `ranks the station above its platforms and entrances`() {
        val where = LngLat(6.958, 50.943)
        val entrance = place("e", "Dom/Hauptbahnhof", "other").copy(lngLat = where, category = "railway=subway_entrance")
        val station = place("s", "Köln Hauptbahnhof", "other").copy(lngLat = where, category = "railway=station")
        assertEquals("s", mergeResults(listOf(entrance, station), emptyList(), "Hauptbahnhof", 8, SearchView(where, 10.0))[0].id)
    }

    @Test
    fun `near Brussels, Grote Markt is the Grand-Place, found by its own-language name`() {
        val brussels = SearchView(LngLat(4.3525, 50.8467), 10.0)
        val leuven = at("W510485147", "Grote Markt", 4.7011, 50.8791, "place=square", "Q1")
        val grandPlace = at("W3517898", "Grand Place", 4.3525, 50.8467, "place=square", "Q2")
        val native = listOf(grandPlace.copy(name = "Grand-Place - Grote Markt"), leuven)
        assertEquals("W3517898", mergeResults(listOf(leuven, grandPlace), listOf(leuven), "Grote Markt", 8, brussels, native)[0].id)
    }

    @Test
    fun `uses a station's city, keeping a fully named destination even far away`() {
        val leeds = at("W1", "Leeds Railway Station", -1.548, 53.795, "building=train_station")
        val riga = at("N2", "Riga Central", 24.12, 56.94, "railway=station").copy(city = "Rīga")
        fun first(q: String, station: Place) =
            mergeResults(listOf(leeds), emptyList(), q, 1, SearchView(riga.lngLat, 10.0), filtered = listOf(station)).first()
        assertEquals(riga, first("Riga railway station", riga))
        val east = riga.copy(id = "N3", name = "Riga East")
        val central = riga.copy(name = "Riga-Central")
        assertEquals(central, mergeResults(listOf(leeds), emptyList(), "Riga Central train station", 1, filtered = listOf(east, central)).first())
        assertEquals(leeds, first("Leeds Railway Station", riga.copy(name = "Leeds")))
    }

    @Test
    fun `uses the city across languages without taking a namesake abroad`() {
        val city = at("R1", "Bruges", 3.22, 51.21, "place=city")
            .copy(country = "be", bbox = listOf(3.13, 51.16, 3.31, 51.36))
        val namesake = at("N2", "Bruges", -0.62, 44.88, "railway=station").copy(country = "fr")
        val building = at("W3", "Station Brugge", 3.22, 51.2, "building=train_station").copy(country = "be", city = "Brügge")
        val other = at("W4", "Gent-Sint-Pieters", 3.71, 51.04, "building=train_station").copy(country = "be")
        fun results(filtered: List<Place>, vararg global: Place) =
            mergeResults(listOf(other), global.toList(), "Bruges railway station", 8, filtered = filtered)
        assertTrue(results(listOf(city, namesake)).isEmpty())
        assertEquals(building, results(listOf(city, namesake), other, building).first())
        assertEquals(namesake, results(listOf(namesake, city)).first())
    }

    @Test
    fun `opens the station itself, not its building, listing or a single stop`() {
        val hamburg = SearchView(LngLat(10.0, 53.55), 10.0)
        val heritage = at("W1", "Hamburg Hauptbahnhof", 10.0068, 53.553, "historic=heritage", "Q1")
        val station = at("N2", "Hamburg Hauptbahnhof", 10.0064, 53.5532, "railway=station", "Q2")
        val stop = at("N3", "Hamburg Hauptbahnhof", 10.007, 53.5509, "railway=stop")
        val merged = mergeResults(listOf(heritage, station, stop), listOf(heritage, station), "Hamburg Hauptbahnhof", 8, hamburg)
        assertEquals("N2", merged[0].id)
        assertEquals(1, merged.count { it.id == "N2" })
    }

    @Test
    fun `opens the station listed as historic even when its name is abbreviated`() {
        val listing = at("W22764481", "Dresden Hauptbahnhof", 13.731467, 51.040393, "historic=railway_station", "Q704354")
        val station = at("N25397500", "Dresden Hbf", 13.732077, 51.040245, "railway=station", "Q704354")
        val works = at("W394612097", "Dresden Hauptbahnhof: Erneuerung Hallendach", 13.736, 51.04, "landuse=construction")
        val results = mergeResults(listOf(listing, station, works), listOf(listing, station), listing.name, 8)
        assertEquals(listOf(station, works), results)
        assertEquals(listOf(station), mergeResults(listOf(listing), listOf(station), listing.name, 1))
        assertEquals(listOf(listing), mergeResults(listOf(listing), emptyList(), listing.name, 8))
    }

    @Test
    fun `keeps a former station unless a nearby station shares its Wikidata item`() {
        val old = at("W1", "Bahnhof", 8.0, 50.0, "historic=railway_station")
        val station = at("N2", old.name, 8.001, 50.0, "railway=station")
        val listed = old.copy(tags = mapOf("wikidata" to "Q1"))
        val other = station.copy(tags = mapOf("wikidata" to "Q2"))
        val far = station.copy(tags = listed.tags, lngLat = LngLat(8.01, 50.0))
        for (pair in listOf(listOf(old, station), listOf(listed, other), listOf(listed, far))) {
            assertEquals(pair, mergeResults(pair, emptyList(), old.name, 8))
        }
    }

    @Test
    fun `keeps a landmark beside the station named after it`() {
        val berlin = SearchView(LngLat(13.41, 52.52), 10.0)
        val gate = at("W518071791", "Brandenburger Tor", 13.3777, 52.5163, "tourism=attraction", "Q82425")
        val station = at("N3862767512", "Brandenburger Tor", 13.381, 52.5166, "railway=station", "Q477185")
        val merged = mergeResults(listOf(gate, station), listOf(gate, station), "Brandenburger Tor", 8, berlin)
        assertEquals(listOf("W518071791", "N3862767512"), ids(merged))
        // … but the station's railway land is the station
        val bremen = SearchView(LngLat(8.81, 53.08), 10.0)
        val hbf = at("N8041901931", "Bremen Hauptbahnhof", 8.8134, 53.0832, "railway=station")
        val land = at("W371237889", "Bremen Hauptbahnhof", 8.8125, 53.0838, "landuse=railway")
        assertEquals(listOf("N8041901931"), ids(mergeResults(listOf(land, hbf), emptyList(), "Bremen Hauptbahnhof", 8, bremen)))
    }

    @Test
    fun `a house number means that address, not the station of the street's name`() {
        val berlin = SearchView(LngLat(13.41, 52.52), 10.0)
        val station = at("N1", "Alexanderplatz", 13.411, 52.521, "railway=station", "Q1", address = "Dircksenstraße 2, 10178 Berlin")
        val house = at("N2", "Alexanderplatz 1", 13.413, 52.522, "place=house", address = "Alexanderplatz 1, 10178 Berlin")
        val shop = at("N3", "dm", 13.413, 52.522, "shop=chemist", address = "Alexanderplatz 1, 10178 Berlin")
        val merged = mergeResults(listOf(station, house, shop), listOf(station), "Alexanderplatz 1", 8, berlin)
        assertEquals(listOf("N2", "N3", "N1"), ids(merged).take(3))
        // with the town after a comma, and a letter with the number
        assertEquals("N2", mergeResults(listOf(station, house, shop), listOf(station), "alexanderplatz 1, Berlin", 8, berlin)[0].id)
        val houseB = house.copy(id = "N4", name = "Alexanderplatz 1b", address = "Alexanderplatz 1b, 10178 Berlin")
        assertEquals("N4", mergeResults(listOf(station, house, houseB), listOf(station), "Alexanderplatz 1 b", 8, berlin)[0].id)
    }

    @Test
    fun `a house here comes first when its street was typed by the name on the sign`() {
        // app in German, map on Tallinn: Viru is shown as Lehmstraße, another town has a Viru too
        fun house(id: Long, street: String, city: String, lon: Double, lat: Double, names: List<String>? = null) = placeFromPhoton(
            PhotonFeature(
                PhotonGeometry(listOf(lon, lat)),
                PhotonProperties(
                    osm_type = "N", osm_id = id, osm_key = "place", osm_value = "house", type = "house",
                    street = street, street_names = names, housenumber = "5", city = city, countrycode = "EE",
                ),
            ),
            "de",
        )!!
        val found = listOf(
            house(3, "Vana-Viru", "Tallinn", 24.75, 59.438),
            house(2, "Viru", "Rakvere", 26.14, 59.34),
            house(1, "Lehmstraße", "Tallinn", 24.748, 59.437, listOf("Viru", "Viru Street")),
        )
        val tallinn = SearchView(LngLat(24.75, 59.437), 10.0)
        assertEquals("Lehmstraße 5", mergeResults(found, found, "Viru 5", 8, tallinn)[0].name)
        assertEquals("N1", mergeResults(found, found, "5 Viru", 8, tallinn)[0].id)
        assertEquals("N1", mergeResults(found, found, "Viru 5, Tallinn", 8, tallinn)[0].id)
        assertEquals("N2", mergeResults(found, found, "Viru 5, Rakvere", 8, tallinn)[0].id)
        assertEquals("N3", mergeResults(found, found, "Viru 7", 8, tallinn)[0].id)
    }

    @Test
    fun `a place searched by its abbreviation comes before what is called after it`() {
        val berlin = SearchView(LngLat(13.4, 52.52), 10.0)
        val taxi = at("N1", "KaDeWe", 13.342, 52.502, "amenity=taxi")
        val store = at("N2", "Kaufhaus des Westens", 13.341, 52.5016, "shop=department_store", "Q1")
            .copy(otherNames = listOf("KaDeWe"))
        // (the geocoder's best guess worldwide is something else here)
        for (q in listOf("KaDeWe", "kadewe ")) {
            assertEquals(q, listOf("N2", "N1"), ids(mergeResults(listOf(taxi, store), emptyList(), q, 8, berlin)))
        }
        // a few small letters are as likely the start of a name: the geocoder's order stays
        val munich = SearchView(LngLat(11.57, 48.14), 10.0)
        val street = at("N3", "Tumblingerstraße", 11.556, 48.126, "highway=residential")
        val uni = at("N4", "Technische Universität", 11.567, 48.149, "amenity=university").copy(otherNames = listOf("TUM"))
        assertEquals(listOf("N4", "N3"), ids(mergeResults(listOf(street, uni), emptyList(), "TUM", 8, munich)))
        assertEquals(listOf("N3", "N4"), ids(mergeResults(listOf(street, uni), emptyList(), "tum", 8, munich)))
        // read from the answer
        val properties = PhotonProperties(name = "Kaufhaus des Westens", other_names = listOf("KaDeWe"), countrycode = "DE")
        val place = placeFromPhoton(PhotonFeature(PhotonGeometry(listOf(13.341, 52.5016)), properties), "de")!!
        assertEquals(listOf("KaDeWe"), place.otherNames)
        assertEquals("Kaufhaus des Westens", place.name)
    }

    @Test
    fun `a French house number means that address in either order`() {
        val lyon = SearchView(LngLat(4.83, 45.76), 10.0)
        val station = at("N1", "Place Bellecour", 4.832, 45.757, "railway=station", "Q1", address = "69002 Lyon")
        val house = at("N2", "1 bis Place Bellecour", 4.833, 45.758, "place=house", address = "1 bis Place Bellecour, 69002 Lyon")
        for (q in listOf("1 bis place Bellecour, Lyon", "1bis Place Bellecour", "Place Bellecour 1 bis")) {
            assertEquals(q, "N2", mergeResults(listOf(station, house), listOf(station), q, 8, lyon)[0].id)
        }
        // a name that starts with a number is none: the well-known place stays before the near one
        val pub = at("N3", "3 Fonteinen", 4.831, 45.761, "amenity=pub", address = "Lyon")
        val brewery = at("N4", "3 Fonteinen", 4.3, 50.76, "craft=brewery", "Q2", address = "Beersel")
        assertEquals(listOf("N4", "N3"), ids(mergeResults(listOf(brewery, pub), emptyList(), "3 Fonteinen", 8, lyon)))
    }

    @Test
    fun `keeps a nearby landmark ahead of a distant airfield sharing its words`() {
        val paris = SearchView(LngLat(2.353, 48.856), 10.0)
        val cathedral = at("W1", "Cathedral of Notre Dame", 2.35, 48.853, "amenity=place_of_worship", "Q2981")
        val field = at("N2", "Altisurface de Notre-Dame-de-la-Salette", 5.963, 44.842, "aeroway=aerodrome")
        val hotel = at("N3", "Hôtel Notre Dame", 2.351, 48.852)
        fun results(airport: Place, global: List<Place> = listOf(cathedral), view: SearchView = paris) =
            ids(mergeResults(listOf(cathedral, hotel), global, "Notre Dame", 8, view, emptyList(), listOf(airport)))
        assertEquals(listOf("W1", "N2", "N3"), results(field))
        // From the next town, the landmark is just outside the view.
        assertEquals("W1", results(field, view = paris.copy(center = LngLat(2.1, 48.85))).first())
        assertEquals(listOf("W1", "N2", "N3"), results(field, emptyList())) // the optional global lookup failed
        val city = place("R4", "Notre Dame", "city")
        assertEquals(listOf("R4", "N2", "W1", "N3"), results(field, listOf(city)))
        // A close airport, its whole name or a well-known airport still wins.
        assertEquals("N2", results(field.copy(lngLat = LngLat(2.55, 49.01))).first())
        assertEquals("N2", results(field.copy(name = "Notre Dame")).first())
        assertEquals("N2", results(field.copy(tags = mapOf("wikidata" to "Q2"))).first())
    }

    @Test
    fun `recognises the full name across a hyphen when ranking a landmark and an airfield`() {
        val view = SearchView(LngLat(6.92, 45.01), 10.0)
        val church = at("W1", "Notre Dame des Neiges", 6.922, 45.007, "amenity=place_of_worship", "Q1")
        val field = at("N2", "Altisurface Notre-Dame-des-Neiges-Abbaye", 3.928, 44.601, "aeroway=aerodrome")
        val sign = at("N3", "Notre-Dame des Neiges", 6.59, 44.897)
        fun results(airport: Place) =
            ids(mergeResults(listOf(church, sign), emptyList(), sign.name, 8, view, emptyList(), listOf(airport)))
        assertEquals(listOf("W1", "N2", "N3"), results(field))
        assertEquals("N2", results(field.copy(name = church.name)).first())
        assertEquals(listOf("W1", "N3"), results(field.copy(name = "Altisurface Notre Dame des Neiges")))
    }

    @Test
    fun `Schiphol is the airport, Frankfurt the city and then its airport`() {
        val amsterdam = SearchView(LngLat(4.9, 52.37), 10.0)
        val hamlet = at("R1", "Schiphol", 4.76, 52.31, kind = "district")
        val station = at("N2", "Schiphol Airport", 4.761, 52.309, "railway=station")
        val airport = at("W3", "Amsterdam Airport Schiphol", 4.76, 52.31, "aeroway=aerodrome", "Q9694")
        assertEquals("W3", mergeResults(listOf(station), listOf(hamlet), "Schiphol", 8, amsterdam, emptyList(), listOf(airport))[0].id)
        val city = at("R4", "Frankfurt am Main", 8.68, 50.11, kind = "city")
        val fra = at("W5", "Frankfurt Airport", 8.57, 50.04, "aeroway=aerodrome")
        val frankfurt = mergeResults(emptyList(), listOf(city), "Frankfurt", 8, amsterdam, emptyList(), listOf(fra))
        assertEquals(listOf("R4", "W5"), ids(frankfurt).take(2))
    }

    @Test
    fun `finds an airport by its code, first, in small letters only where no name starts so`() {
        val amsterdam = SearchView(LngLat(4.9, 52.37), 10.0)
        val city = at("R4", "Frankfurt am Main", 8.68, 50.11, kind = "city")
        val fra = at("W5", "Frankfurt Airport", 8.57, 50.04, "aeroway=aerodrome")
            .let { it.copy(tags = it.tags + mapOf("iata" to "FRA", "icao" to "EDDF")) }
        fun ids(q: String) = ids(mergeResults(emptyList(), listOf(city), q, 8, amsterdam, emptyList(), listOf(fra))).take(2)
        assertEquals(listOf("W5", "R4"), ids("FRA"))
        assertEquals(listOf("W5", "R4"), ids("EDDF"))
        // in small letters the start of a name: "fra" is on the way to Frankfurt; "eddf" is no name
        assertEquals(listOf("R4"), ids("fra"))
        val eddelak = at("R10", "Eddelak", 9.15, 53.95, kind = "village")
        assertEquals(listOf("W5", "R10"), ids(mergeResults(listOf(eddelak), emptyList(), "eddf", 8, amsterdam, emptyList(), listOf(fra))))
        // a business named after the code is no name on the way: "cgn" beside "CGN Pharma GmbH"
        val cgnCode = at("W14", "Köln/Bonn Airport", 7.14, 50.87, "aeroway=aerodrome")
            .let { it.copy(tags = it.tags + mapOf("iata" to "CGN", "icao" to "EDDK")) }
        val pharma = at("N13", "CGN Pharma GmbH", 6.95, 50.94)
        assertEquals(listOf("W14", "N13"), ids(mergeResults(listOf(pharma), emptyList(), "cgn", 8, amsterdam, emptyList(), listOf(cgnCode))))
        // "bon" near Bonn: Bonn, not Bonaire's airport (BON)
        val bonaire = at("W11", "Bonaire International Airport", -68.27, 12.13, "aeroway=aerodrome")
            .let { it.copy(tags = it.tags + mapOf("iata" to "BON")) }
        val bonnCity = at("R12", "Bonn", 7.1, 50.73, kind = "city")
        assertEquals(listOf("R12"), ids(mergeResults(emptyList(), listOf(bonnCity), "bon", 8, amsterdam, emptyList(), listOf(bonaire))))
        // not its code: the filtered lookup's best aerodrome stays out
        assertEquals(listOf("R4"), ids("FRB"))
        // a short word of its name only where a place is called just that
        val denHaag = at("R6", "Den Haag", 4.3, 52.08, kind = "city")
        val helder = at("W7", "Den Helder Airport", 4.78, 52.92, "aeroway=aerodrome")
        assertEquals(listOf("R6"), ids(mergeResults(emptyList(), listOf(denHaag), "Den", 8, amsterdam, emptyList(), listOf(helder))))
        val bonn = at("R8", "Bonn", 7.1, 50.73, kind = "city")
        val cgn = at("W9", "Köln/Bonn Airport", 7.14, 50.87, "aeroway=aerodrome")
        assertEquals(listOf("R8", "W9"), ids(mergeResults(emptyList(), listOf(bonn), "Bonn", 8, amsterdam, emptyList(), listOf(cgn))))
        assertEquals("FRA", queryAsAirportCode(" fra "))
        assertNull(queryAsAirportCode("1012"))
    }

    @Test
    fun `car parks and bus stops of a name come after the place, unless they are asked for`() {
        val parking = at("P", "IKEA", 6.95, 50.94, "amenity=parking")
        val store = at("S", "IKEA", 6.951, 50.941, "shop=furniture")
        assertEquals(listOf("S", "P"), ids(mergeResults(listOf(parking, store), emptyList(), "IKEA", 8, cologne)))
        val garage = at("G", "Parkhaus Dom", 6.95, 50.94, "amenity=parking")
        val cafe = at("C", "Café am Parkhaus Dom", 6.951, 50.941, "amenity=cafe")
        assertEquals(listOf("G", "C"), ids(mergeResults(listOf(garage, cafe), emptyList(), "Parkhaus Dom", 8, cologne)))
    }

    // ---- chains (brand search; web: "chains (brand search)") ----

    private val riedlingen = SearchView(LngLat(9.475, 48.155), 40.0)
    private fun store(id: String, city: String, lon: Double, lat: Double, brand: String = "IKEA", category: String = "shop=furniture", name: String = "IKEA", wikidata: String? = null) =
        Place(
            id = id, name = name, lngLat = LngLat(lon, lat), address = city, category = category,
            tags = mapOf("brand" to brand) + (wikidata?.let { mapOf("wikidata" to it) } ?: emptyMap()),
        )
    private val ulm = store("W1", "Ulm", 10.02, 48.39)
    private val sindelfingen = store("W2", "Sindelfingen", 9.0, 48.69)
    private val ludwigsburg = store("W3", "Ludwigsburg", 9.17, 48.92)
    // well known (Wikidata): still no landmark before the nearest stores
    private val taufkirchen = store("W4", "Taufkirchen", 11.6, 48.04, wikidata = "Q1")
    private val tower = Place(id = "N5", name = "IKEA", lngLat = LngLat(6.79, 51.23), address = "Düsseldorf", category = "man_made=tower")
    private val carSharing = tower.copy(id = "N6", address = "Köln", category = "amenity=car_sharing")
    private val landuse = tower.copy(id = "W7", address = "Bielefeld", category = "landuse=retail")
    private val restaurant = store("N8", "Ulm", 10.021, 48.391, category = "amenity=fast_food", name = "IKEA Restaurant")
    private val textSearch = listOf(taufkirchen, tower, ulm, landuse, carSharing, restaurant)

    @Test
    fun `a chain shows its nearest stores, not the tower or car sharing`() {
        // the land use is a "locality" to Photon
        val global = listOf(taufkirchen, landuse.copy(kind = "locality"))
        val got = ids(mergeResults(textSearch, global, "ikea", 8, riedlingen, brand = listOf(ulm, sindelfingen, ludwigsburg)))
        // a farther store the text search found is the chain list's; its restaurant (another
        // class) stays after the stores; things beside them that only carry the name are left out
        assertEquals(listOf("W1", "W2", "W3", "N8"), got)
        // without a chain the text search's order is kept
        val plain = ids(mergeResults(textSearch, emptyList(), "ikea", 8, riedlingen))
        assertTrue(plain.contains("W4"))
        assertTrue(plain.indexOf("N5") < plain.indexOf("N8"))
    }

    @Test
    fun `a bank mapped by name only is one of the chain's stores, its bus stop isn't`() {
        fun bank(id: String, brand: String? = null) = Place(
            id = id, name = "Sparkasse", lngLat = LngLat(9.47, 48.15), address = id, category = "amenity=bank",
            tags = brand?.let { mapOf("brand" to it) } ?: emptyMap(),
        )
        val stop = bank("N3").copy(category = "highway=bus_stop")
        assertEquals(
            listOf("N1", "N2"),
            ids(mergeResults(listOf(stop, bank("N2")), emptyList(), "sparkasse", 8, riedlingen, brand = listOf(bank("N1", "Sparkasse")))),
        )
    }

    @Test
    fun `keeps what only shares the chain's word - the pharmacy, the hamlet, the street`() {
        // near Hamburg, a chain of bakeries called "Wolf" (were it big and near enough to be one)
        val near = SearchView(LngLat(9.99, 53.55), 20.0)
        fun at(id: String, name: String, category: String, kind: String? = null, address: String? = null, brand: String? = null) =
            Place(
                id = id, name = name, lngLat = LngLat(9.99, 53.55), category = category, kind = kind, address = address,
                tags = brand?.let { mapOf("brand" to it) } ?: emptyMap(),
            )
        val bakery = at("B1", "Wolf", "shop=bakery", brand = "Wolf")
        val textSearch = listOf(
            at("N1", "Wolf Apotheke", "amenity=pharmacy"),
            at("N2", "Restaurant Wolf", "amenity=restaurant"),
            at("N3", "Wolf", "place=hamlet", kind = "locality", address = "Hamburg"),
            at("W4", "Am Wolf", "highway=residential"),
            // what stands beside a store and carries its name: left out
            at("N5", "Wolf", "amenity=parking"),
            at("W6", "Wolf", "building=retail"),
        )
        assertEquals(
            listOf("B1", "N1", "N2", "N3", "W4"),
            ids(mergeResults(textSearch, emptyList(), "wolf", 10, near, brand = listOf(bakery))),
        )
        // "Bäckerei Müller" isn't one of the chemist's stores, and stays
        val muller = at("M1", "Müller", "shop=chemist", brand = "Müller")
        val others = listOf(at("M2", "Bäckerei Müller", "shop=bakery"), at("M3", "Müller", "highway=bus_stop"))
        assertEquals(listOf("M1", "M2"), ids(mergeResults(others, emptyList(), "müller", 10, near, brand = listOf(muller))))
    }

    // ---- chains near the user (web: "chains near the user") ----

    private fun chainPlace(id: String, name: String, lon: Double, lat: Double, category: String, brand: String? = null, address: String? = null) =
        Place(
            id = id, name = name, lngLat = LngLat(lon, lat), category = category, address = address,
            tags = brand?.let { mapOf("brand" to it) } ?: emptyMap(),
        )

    @Test
    fun `a chain leads only when its nearest store is within 15 km, or nothing in view carries the word`() {
        val view = SearchView(LngLat(6.96, 50.94), 10.0)
        // the Dutch DIY chain's nearest stores, 70–90 km from Cologne
        val praxis = listOf(
            chainPlace("P1", "Praxis", 5.98, 51.0, "shop=doityourself", "Praxis"),
            chainPlace("P2", "Praxis", 5.8, 51.2, "shop=doityourself", "Praxis"),
        )
        val doctor = chainPlace("D1", "Praxis Dr. Weber", 6.95, 50.94, "amenity=doctors")
        assertFalse(chainLeads(praxis, listOf(doctor), "praxis", view))
        // the whole city on the map (z9: 78 km around): the stores are in it, the doctors still lead
        assertFalse(chainLeads(praxis, listOf(doctor), "praxis", SearchView(LngLat(6.96, 50.94), 78.0)))
        // at 15 km the line: a store 12 km away leads, one 20 km away doesn't against the doctor
        val z9 = SearchView(LngLat(6.96, 50.94), 78.0)
        val at12 = chainPlace("P3", "Praxis", 7.13, 50.94, "shop=doityourself", "Praxis")
        val at20 = chainPlace("P4", "Praxis", 7.244, 50.94, "shop=doityourself", "Praxis")
        assertTrue(chainLeads(listOf(at12), listOf(doctor), "praxis", z9))
        assertFalse(chainLeads(listOf(at20), listOf(doctor), "praxis", z9))
        // nothing called "Praxis" here but a car park: the stores
        val parking = chainPlace("C1", "Praxis", 6.95, 50.94, "amenity=parking")
        assertTrue(chainLeads(praxis, listOf(parking), "praxis", view))
        // "ikea" in Riedlingen: the chain's own restaurant in view doesn't count against it
        val ulm = chainPlace("W1", "IKEA", 10.02, 48.39, "shop=furniture", "IKEA")
        val restaurant = chainPlace("N8", "IKEA Restaurant", 9.48, 48.16, "amenity=fast_food", "IKEA")
        assertTrue(chainLeads(listOf(ulm), listOf(restaurant), "ikea", SearchView(LngLat(9.475, 48.155), 10.0)))
        // a store in view leads whatever else is called so
        val store = chainPlace("M1", "Müller", 6.96, 50.95, "shop=chemist", "Müller")
        val bakery = chainPlace("M2", "Bäckerei Müller", 6.95, 50.94, "shop=bakery")
        assertTrue(chainLeads(listOf(store), listOf(bakery), "müller", view))
        assertFalse(chainLeads(emptyList(), emptyList(), "praxis", view))
    }

    @Test
    fun `only the stores near the nearest one are suggested`() {
        // "quick" in Hamburg: 9 km, then 114 and 419 km
        val quick = listOf(
            chainPlace("Q1", "Quick", 10.1, 53.5, "amenity=fast_food", "Quick"),
            chainPlace("Q2", "Quick", 8.3, 53.5, "amenity=fast_food", "Quick"),
            chainPlace("Q3", "Quick", 4.4, 51.2, "amenity=fast_food", "Quick"),
        )
        assertEquals(listOf("Q1"), ids(nearStores(quick, LngLat(9.99, 53.55))))
        // IKEA near Riedlingen: 46, 70, 88 and 107 km, all of them
        val ikea = listOf(
            chainPlace("I1", "IKEA", 10.02, 48.39, "shop=furniture", "IKEA"),
            chainPlace("I2", "IKEA", 9.0, 48.69, "shop=furniture", "IKEA"),
            chainPlace("I3", "IKEA", 9.17, 48.92, "shop=furniture", "IKEA"),
            chainPlace("I4", "IKEA", 10.83, 48.43, "shop=furniture", "IKEA"),
        )
        assertEquals(4, nearStores(ikea, LngLat(9.475, 48.155)).size)
        // ING from Munich: its office in Nürnberg (150 km), not Frankfurt (300 km) or Luxembourg
        val ing = listOf(
            chainPlace("O1", "ING", 11.08, 49.45, "office=company", "ING"),
            chainPlace("O2", "ING", 8.65, 50.1, "office=company", "ING"),
            chainPlace("O3", "ING", 6.13, 49.6, "office=company", "ING"),
        )
        assertEquals(listOf("O1"), ids(nearStores(ing, LngLat(11.575, 48.137))))
    }

    @Test
    fun `keeps the chain's other places and its buildings with names of their own`() {
        val munich = SearchView(LngLat(11.575, 48.137), 10.0)
        // ING: its stores are offices, its cash machines near by stay
        val office = chainPlace("O1", "ING", 11.08, 49.45, "office=company", "ING", "Nürnberg")
        val atm = chainPlace("A1", "ING", 11.57, 48.14, "amenity=atm", "ING", "München")
        assertEquals(listOf("O1", "A1"), ids(mergeResults(listOf(atm), emptyList(), "ing", 8, munich, brand = listOf(office))))
        // BMW: the headquarters is a building to go to, not one beside a dealer; a building named
        // just "BMW" is the dealer's
        val dealer = chainPlace("B1", "BMW", 11.6, 48.15, "shop=car", "BMW")
        val textSearch = listOf(
            chainPlace("H1", "BMW Headquarters", 11.556, 48.177, "building=office"),
            chainPlace("H2", "BMW", 11.601, 48.151, "building=retail", address = "Frankfurter Ring"),
        )
        assertEquals(listOf("B1", "H1"), ids(mergeResults(textSearch, emptyList(), "bmw", 8, munich, brand = listOf(dealer))))
    }

    @Test
    fun `names the chain the query names, not a longer one nearer by`() {
        fun station(id: String, brand: String) = store(id, "X", 10.0, 56.0, brand = brand, category = "amenity=fuel", name = brand)
        assertEquals("OK", brandMatch("ok", listOf(station("1", "OK express"), station("2", "OK"), station("3", "OK express")))?.name)
    }

    @Test
    fun `names the chain as most of its stores spell it, and keys brands like the geocoder`() {
        fun aldi(id: String, brand: String) = store(id, "X", 9.4, 48.1, brand = brand, category = "shop=supermarket", name = "Aldi")
        assertEquals(
            BrandMatch("Aldi Süd", "aldi", "shop=supermarket"),
            brandMatch("aldi ", listOf(aldi("1", "ALDI SÜD"), aldi("2", "Aldi Süd"), aldi("3", "Aldi Süd"))),
        )
        assertNull(brandMatch("aldi", emptyList()))
        assertEquals(listOf("1"), ids(mergeResults(listOf(aldi("4", "Aldi Nord")), emptyList(), "aldi", 8, riedlingen, brand = listOf(aldi("1", "ALDI SÜD")))))
        assertEquals(listOf("mcdonalds"), brandWords("McDonald's"))
        assertEquals(listOf("aldi", "sud"), brandWords("ALDI SÜD"))
        assertEquals(listOf("dm", "drogerie", "markt"), brandWords("dm-drogerie markt"))
    }

    // ---- places from the geocoder's answers ----

    private fun features(path: String) = lenientJson.decodeFromString<PhotonResponse>(fixture(path)).features

    @Test
    fun `reads a place with its address, OSM object, tags and extent`() {
        val cathedral = placeFromPhoton(features("search/reverse-koelner-dom-en.json").single(), "en")!!
        assertEquals("W4532022", cathedral.id)
        assertEquals("Cologne Cathedral", cathedral.name)
        assertEquals(LngLat(6.958138, 50.9413035), cathedral.lngLat)
        assertEquals("Domkloster 4, 50667 Cologne, Germany", cathedral.address)
        assertEquals("amenity=place_of_worship", cathedral.category)
        assertEquals("way", cathedral.osmType)
        assertEquals(4532022L, cathedral.osmId)
        assertEquals("house", cathedral.kind)
        assertEquals("de", cathedral.country)
        assertEquals("Q4176", cathedral.tags["wikidata"])
        assertEquals("06:00-20:00", cathedral.tags["opening_hours"])
        // Photon's extent is west, north, east, south
        assertEquals(listOf(6.9570708, 50.9409171, 6.9591516, 50.9416969), cathedral.bbox)
        assertTrue(cathedral.bounds!!.contains(cathedral.lngLat))
        assertFalse(cathedral.isPin || cathedral.isMyLocation)
    }

    @Test
    fun `country labels follow language switches and unknown codes keep this result's own text`() {
        val street = PhotonProperties(street = "Domkloster", housenumber = "4", countrycode = "de")
        assertEquals("Domkloster 4, Germany", formatAddress(street, "en"))
        assertEquals("Domkloster 4, Deutschland", formatAddress(street, "de"))
        assertEquals("Domkloster 4, Germany", formatAddress(street, "en"))
        val unknown = PhotonProperties(countrycode = "QZ", country = "Atlantis")
        assertEquals("Atlantis", formatAddress(unknown, "en"))
        assertEquals("Other", formatAddress(unknown.copy(country = "Other"), "en"))
    }

    @Test
    fun `names the country in the UI language, whatever language the geocoder answered in`() {
        // asked in German: "Niederlande", "Nordholland"
        val amsterdam = features("search/amsterdam-de.json").first()
        assertEquals("Nordholland, Niederlande", placeFromPhoton(amsterdam, "de")!!.address)
        assertEquals("Nordholland, Netherlands", placeFromPhoton(amsterdam, "en")!!.address)
        assertEquals("Nordholland, Nederland", placeFromPhoton(amsterdam, "nl")!!.address)
        assertEquals("Nordholland, Pays-Bas", placeFromPhoton(amsterdam, "fr")!!.address)
        val place = placeFromPhoton(amsterdam, "de")!!
        assertEquals("R271110", place.id)
        assertEquals("relation", place.osmType)
        assertEquals("city", place.kind)
        assertEquals("nl", place.country)
        assertEquals(listOf(4.7287776, 52.2781742, 5.0791622, 52.4310638), place.bbox)
        // (at sea the geocoder says "": unknown, as on the web)
        assertNull(placeFromPhoton(amsterdam.copy(properties = amsterdam.properties.copy(countrycode = "")), "de")!!.country)
    }

    private fun feature(properties: PhotonProperties, lon: Double = 6.95, lat: Double = 50.94) =
        PhotonFeature(PhotonGeometry(listOf(lon, lat)), properties)

    @Test
    fun `composes an address from what is there, without repeating the name`() {
        assertEquals("Hauptstraße 5, 10115 Berlin", formatAddress(PhotonProperties(street = "Hauptstraße", housenumber = "5", postcode = "10115", city = "Berlin"), "de"))
        assertEquals("12 Rue Haute, 59000 Lille, Frankreich", formatAddress(PhotonProperties(street = "Rue Haute", housenumber = "12", postcode = "59000", city = "Lille", countrycode = "FR"), "de"))
        // a village without streets: with county and state
        assertEquals(
            "Kleinkleckersdorf, Kreis Nirgendwo, Bayern, Deutschland",
            formatAddress(PhotonProperties(name = "Hof", locality = "Kleinkleckersdorf", county = "Kreis Nirgendwo", state = "Bayern", countrycode = "DE"), "de"),
        )
        // a city: not "Berlin, Berlin"
        assertEquals("Deutschland", formatAddress(PhotonProperties(name = "Berlin", state = "Berlin", country = "Germany", countrycode = "de"), "de"))
        // a code Java has no name for: what the geocoder said
        assertEquals("Atlantis", formatAddress(PhotonProperties(name = "X", country = "Atlantis", countrycode = "QZ"), "en"))
        assertEquals("", formatAddress(PhotonProperties(name = "X"), "en"))
    }

    @Test
    fun `keeps a distinct local name without repeating the title`() {
        fun place(local: String?) = placeFromPhoton(feature(PhotonProperties(name = "Berlin Zoo", local_name = local)), "en")!!
        assertEquals("Berlin Zoo", place("Zoo Berlin").name)
        assertEquals("Zoo Berlin", place(" Zoo Berlin ").localName)
        assertNull(place(" BERLIN  zoo ").localName)
        assertNull(place(" ").localName)
        assertNull(place(null).localName)
    }

    @Test
    fun `facilities use the local kind when unnamed and keep the address`() {
        val p = PhotonProperties(osm_key = "amenity", osm_value = "drinking_water", city = "Köln")
        val water = placeFromPhoton(feature(p), "de")!!
        assertEquals("Trinkwasser", water.name)
        assertEquals("Köln", water.address)
        assertEquals("Brunnen", placeFromPhoton(feature(p.copy(name = "Brunnen")), "de")!!.name)
        assertEquals("Toilettes", placeFromPhoton(feature(p.copy(osm_value = "toilets")), "fr")!!.name)
        val atm = p.copy(osm_value = "atm")
        assertEquals("Pinautomaat", placeFromPhoton(feature(atm), "nl")!!.name)
        assertEquals("Domkloster 4", placeFromPhoton(feature(atm.copy(street = "Domkloster", housenumber = "4")), "de")!!.name)
        assertEquals("Playground", placeFromPhoton(feature(p.copy(osm_key = "leisure", osm_value = "playground")), "en")!!.name)
    }

    @Test
    fun `names a result without a name by its address, city or country`() {
        assertEquals("Domkloster 4", placeFromPhoton(feature(PhotonProperties(street = "Domkloster", housenumber = "4", city = "Köln")), "de")!!.name)
        assertEquals("Köln", placeFromPhoton(feature(PhotonProperties(city = "Köln")), "de")!!.name)
        assertEquals("Belgien", placeFromPhoton(feature(PhotonProperties(country = "Belgien")), "de")!!.name)
        assertEquals("?", placeFromPhoton(feature(PhotonProperties()), "de")!!.name)
        // OSM's list values as text
        assertEquals(
            "Bahnhofsgarage / Konzerthausgarage",
            placeFromPhoton(feature(PhotonProperties(name = "Bahnhofsgarage;Konzerthausgarage")), "de")!!.name,
        )
    }

    @Test
    fun `gives a result without an OSM object its coordinates as id and no address when there is none`() {
        val place = placeFromPhoton(feature(PhotonProperties(name = "Somewhere", osm_type = "N"), 6.9583, 50.9413), "en")!!
        assertEquals("6.9583,50.9413", place.id)
        assertNull(place.osmType)
        assertNull(place.osmId)
        assertNull(place.address)
        assertNull(place.category)
        assertNull(place.bbox)
        assertEquals(emptyMap<String, String>(), place.tags)
        // without coordinates it is no place
        assertNull(placeFromPhoton(PhotonFeature(PhotonGeometry(listOf(6.95)), PhotonProperties(name = "X")), "en"))
    }

    @Test
    fun `a country code that is none takes the answer's own country name`() {
        val address = formatAddress(PhotonProperties(city = "Köln", country = "Deutschland", countrycode = "Germany"), "en")
        assertEquals("Köln, Deutschland", address)
        // nor one that only uppercases into one ("ß" → "SS", South Sudan)
        assertEquals("Köln, Deutschland", formatAddress(PhotonProperties(city = "Köln", country = "Deutschland", countrycode = "ß"), "en"))
    }

    // ---- the client ----

    private val http = FakeHttp()
    private var language = "en"
    private val geocoder = Geocoder(http) { language }
    private val amsterdam = LngLat(4.9, 52.37)

    private fun Request.kind() = when {
        param("osm_tag") != null -> "airports"
        param("lang") == "default" -> "native"
        param("location_bias_scale") != null -> "local"
        else -> "global"
    }

    /** The four answers recorded for "Kölner Dom" in an English UI with the map on Amsterdam. */
    private fun koelnerDom(request: Request) = ok(
        fixture(
            when (request.kind()) {
                "airports" -> "search/koelner-dom-airport-en.json"
                "native" -> "search/koelner-dom-native.json"
                "local" -> "search/koelner-dom-local-en.json"
                else -> "search/koelner-dom-global-en.json"
            },
        ),
    )

    private fun searches() = http.to("/api/search/api")

    @Test
    fun `keeps the city when only the words railway station matched elsewhere`() = runTest {
        val leeds = """{"geometry":{"coordinates":[-1.548,53.795]},"properties":{
            "osm_type":"W","osm_id":1,"osm_key":"building","osm_value":"train_station","name":"Leeds Railway Station"}}"""
        val stations = """{"geometry":{"coordinates":[14.04,57.19]},"properties":{
            "osm_type":"N","osm_id":2,"osm_key":"railway","osm_value":"station","name":"Värnamo"}},
            {"geometry":{"coordinates":[27.912,43.198]},"properties":{
            "osm_type":"N","osm_id":3,"osm_key":"railway","osm_value":"station","name":"Varna"}}"""
        var offline = false
        http.on("/api/search/api") { r ->
            val features = when {
                r.param("osm_tag") == null -> leeds
                r.params("osm_tag").toSet() == setOf("railway:station", "place:city") &&
                    r.param("q") == "Varna" && r.param("lang") == "en" -> stations
                else -> ""
            }
            HttpResponse(200, """{"features":[$features]}""", local = offline)
        }
        val near = LngLat(9.5, 50.85)
        val phone = Geocoder(http, phoneAnswers = { offline }) { "de" }
        for (q in listOf("Varna railway station", "Train station in Varna", "Varna, rail station", "Varna Central railway station")) {
            for (local in listOf(false, true)) {
                offline = local
                val found = phone.find(q, near)
                assertEquals(local, found.fromPhone)
                assertEquals(q, listOf("N3", "W1"), ids(found.places))
            }
        }
    }

    @Test
    fun `finds a named station missing among its shops with the existing filtered lookup`() = runTest {
        val shop = """{"geometry":{"coordinates":[-4.2576,55.8603]},"properties":{
            "osm_type":"N","osm_id":1,"osm_key":"shop","osm_value":"gift","name":"Scribbler"}}"""
        val station = """{"geometry":{"coordinates":[-4.2584,55.8583]},"properties":{
            "osm_type":"N","osm_id":2,"osm_key":"railway","osm_value":"station","name":"Glasgow Central"}}"""
        var offline = false
        http.on("/api/search/api") { r ->
            val feature = when (r.param("osm_tag")) {
                null -> shop
                "railway:station" -> station
                else -> ""
            }
            HttpResponse(200, """{"features":[$feature]}""", local = offline)
        }
        http.on("/api/search/brand") { ok("""{"features":[]}""") }
        val near = LngLat(9.5, 50.85)
        val query = "Glasgow Central Station"
        val found = geocoder.find(query, near, 5.0, brands = true)
        assertEquals(listOf("N2", "N1"), ids(found.places))
        assertEquals(5, http.requests.size)
        val filtered = searches().single { it.param("osm_tag") != null }
        assertEquals("Glasgow Central", filtered.param("q"))
        assertNull(filtered.param("lon"))
        assertEquals("5", filtered.param("limit"))
        assertTrue(found.complete)
        assertEquals(listOf("N1"), ids(geocoder.searchPlaces("Scribbler Glasgow Central Station", near)))
        http.requests.clear()
        geocoder.searchPlaces("Naval Air Station", near)
        assertEquals(listOf("aeroway:aerodrome"), searches().mapNotNull { it.param("osm_tag") })

        offline = true
        http.requests.clear()
        val phone = Geocoder(http, phoneAnswers = { true }) { language }
        val local = phone.find(query, near, 5.0)
        assertTrue(local.fromPhone)
        assertEquals(found.places, local.places)
        assertEquals(listOf(null, "railway:station"), searches().map { it.param("osm_tag") })
    }

    @Test
    fun `only fills in a missing station beside a tenant, keeping literal names and existing results`() {
        val cafe = at("1", "Costa", -3.189, 55.952, "amenity=cafe")
        val station = at("2", "Edinburgh Waverley", -3.190, 55.952, "railway=station")
        val query = "Edinburgh Waverley Station"
        fun results(local: List<Place>, extra: Place = station) =
            mergeResults(local, emptyList(), query, 8, null, emptyList(), listOf(extra))
        assertEquals(listOf(station, cafe), results(listOf(cafe)))
        assertEquals(listOf(cafe), results(listOf(cafe), station.copy(lngLat = LngLat(1.0, 1.0))))
        assertEquals(listOf(cafe), results(listOf(cafe), station.copy(name = "Waverley")))
        assertEquals(listOf(cafe, station), results(listOf(cafe, station)))
        val named = cafe.copy(name = query)
        assertEquals(listOf(named), results(listOf(named)))
        val bus = cafe.copy(category = "amenity=bus_station")
        assertEquals(listOf(bus), results(listOf(bus)))
        val taxi = cafe.copy(name = "Leicester Station", category = "amenity=taxi")
        val stationByTaxi = station.copy(name = "Leicester")
        val found = mergeResults(listOf(taxi), emptyList(), taxi.name, 8, filtered = listOf(stationByTaxi))
        assertEquals(listOf(stationByTaxi, taxi), found)
    }

    @Test
    fun `a search near the map asks four questions and puts the landmark first`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        val results = geocoder.searchPlaces("Kölner Dom", near = amsterdam, zoom = 12.0)

        val byKind = searches().associateBy { it.kind() }
        assertEquals(setOf("local", "global", "native", "airports"), byKind.keys)
        assertEquals(4, searches().size)
        assertEquals(
            listOf("q" to "Kölner Dom", "limit" to "8", "lang" to "en", "lon" to "4.90000", "lat" to "52.37000", "zoom" to "14", "location_bias_scale" to "0.3"),
            byKind.getValue("local").query,
        )
        // the global one says only roughly where the map is: which country it shows
        assertEquals(
            listOf("q" to "Kölner Dom", "limit" to "5", "lang" to "en", "lon" to "4.9", "lat" to "52.4", "zoom" to "4"),
            byKind.getValue("global").query,
        )
        assertEquals(
            listOf("q" to "Kölner Dom", "limit" to "8", "lang" to "default", "lon" to "4.90000", "lat" to "52.37000", "zoom" to "14", "location_bias_scale" to "0.3"),
            byKind.getValue("native").query,
        )
        assertEquals(
            listOf("q" to "Kölner Dom", "limit" to "1", "lang" to "en", "osm_tag" to "aeroway:aerodrome"),
            byKind.getValue("airports").query,
        )

        // the cathedral, found by its German name, shown with its English one; then what has
        // both words in its name
        assertEquals("W4532022", results[0].id)
        assertEquals("Cologne Cathedral", results[0].name)
        assertEquals("Domkloster 4, 50667 Cologne, Germany", results[0].address)
        assertEquals("Kölner Dom - Zentralkasse", results[1].name)
        assertEquals("Zum Kölner Dom", results[2].name)
        assertTrue(results.size <= 8)
        assertEquals(results.map { it.id }.distinct(), results.map { it.id })
        assertEquals(results.map { it.name to it.address }.distinct(), results.map { it.name to it.address })
    }

    @Test
    fun `when the phone answers, a search asks one question and says so`() = runTest {
        http.on("/api/search/api") { r -> koelnerDom(r).let { HttpResponse(it.status, it.body, local = true) } }
        val phone = Geocoder(http, phoneAnswers = { true }) { language }
        val found = phone.find("Kölner Dom", near = amsterdam, zoom = 12.0)
        assertEquals(listOf("local"), searches().map { it.kind() })
        assertTrue(found.fromPhone)
        // (the answer of the local query alone, in its order)
        assertTrue(found.places.isNotEmpty())
        // the server's answer is no phone's
        http.on("/api/search/api", ::koelnerDom)
        assertFalse(geocoder.find("Kölner Dom", near = amsterdam, zoom = 12.0).fromPhone)
    }

    @Test
    fun `when the phone answers, an airport code in small letters asks it for the airport too`() = runTest {
        val none = """{"type":"FeatureCollection","features":[]}"""
        val fra = """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point",""" +
            """"coordinates":[8.57,50.04]},"properties":{"osm_type":"W","osm_id":5,"osm_key":"aeroway",""" +
            """"osm_value":"aerodrome","name":"Frankfurt Airport","extra":{"iata":"FRA","icao":"EDDF"}}}]}"""
        http.on("/api/search/api") { r -> HttpResponse(200, if (r.kind() == "airports") fra else none, local = true) }
        val phone = Geocoder(http, phoneAnswers = { true }) { language }
        val found = phone.find("eddf", near = amsterdam, zoom = 12.0)
        assertEquals(listOf("local", "airports"), searches().map { it.kind() })
        assertEquals(listOf("W5"), found.places.map { it.id })
        // not a code: one question, as before
        http.requests.clear()
        phone.find("Kölner Dom", near = amsterdam, zoom = 12.0)
        assertEquals(listOf("local"), searches().map { it.kind() })
    }

    @Test
    fun `the search is biased more tightly than the view, between zoom 4 and 16`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        suspend fun biasAt(zoom: Double): String? {
            http.requests.clear()
            geocoder.searchPlaces("Kölner Dom", near = amsterdam, zoom = zoom)
            return searches().first { it.kind() == "local" }.param("zoom")
        }
        assertEquals("14", biasAt(12.0))
        assertEquals("15", biasAt(12.5))
        assertEquals("16", biasAt(15.4))
        assertEquals("16", biasAt(19.0))
        assertEquals("7", biasAt(5.2))
        assertEquals("4", biasAt(1.0))
    }

    @Test
    fun `without a map position there is one question, in the geocoder's order`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        val results = geocoder.searchPlaces("Kölner Dom", limit = 5)
        assertEquals(listOf(listOf("q" to "Kölner Dom", "limit" to "5", "lang" to "en")), searches().map { it.query })
        assertEquals(
            listOf("Cologne Cathedral", "Kölner Dom - Zentralkasse", "Kölner Domshop"),
            results.take(3).map { it.name },
        )
        assertEquals(5, results.size)
    }

    @Test
    fun `without a map position the preview and the search both offer the town, not a remote point`() = runTest {
        fun feature(type: String, id: Long, tag: String, kind: String, lon: Double, lat: Double, extent: String = "") =
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[$lon,$lat]},"properties":{"osm_type":"$type","osm_id":$id,
            ${tag.split("=").let { (k, v) -> """"osm_key":"$k","osm_value":"$v"""" }},"type":"$kind","name":"Oberstdorf","countrycode":"DE"$extent}}"""
        val area = feature("R", 958128, "boundary=administrative", "city", 10.3119292, 47.3708539, ""","extent":[10.0829,47.4716,10.3893,47.2701]""")
        val town = feature("N", 1580312096, "place=town", "district", 10.2774409, 47.4104347)
        http.on("/api/search/api") { ok("""{"type":"FeatureCollection","features":[$area,$town]}""") }
        val key = SuggestionKey("Oberstdorf", null, 12.0, "de", "https://example.org")
        for (places in listOf(geocoder.preview(key), geocoder.searchPlaces(key.text))) {
            assertEquals(listOf("R958128" to LngLat(10.2774409, 47.4104347)), places.map { it.id to it.lngLat })
        }
    }

    @Test
    fun `no far place comes first when the geocoder says the query is a kind of place`() = runTest {
        fun library(id: Int, name: String, lon: Double, lat: Double, extra: String = "") =
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[$lon,$lat]},"properties":{"osm_type":"N","osm_id":$id,
            "osm_key":"amenity","osm_value":"library","type":"house","name":"$name","countrycode":"DE","extra":{$extra}}}"""
        val far = library(1, "Amerika-Gedenkbibliothek", 13.4, 52.5, """"wikidata":"Q1"""")
        val near = library(2, "Stadtbibliothek", 9.18, 48.78)
        suspend fun ids(kind: String): List<String> {
            http.on("/api/search/api") { request ->
                val asked = request.query.toMap()
                val features = if ("osm_tag" in asked) "" else if (asked["zoom"] == "4") far else near
                ok("""{"type":"FeatureCollection","features":[$features]$kind}""")
            }
            return geocoder.searchPlaces("bücherei", near = LngLat(9.18, 48.78), zoom = 14.0).map { it.id }
        }
        assertEquals(listOf("N2"), ids(""","kind_word":true"""))
        // a geocoder that doesn't say so
        assertEquals("N1", ids("").first())

        // the suggestions while typing and the phone's own answer: one question, the same rule
        val street = library(3, "Bücherei-Weg", 9.2, 48.8).replace(""""osm_key":"amenity","osm_value":"library"""", """"osm_key":"highway","osm_value":"residential"""")
        val known = library(4, "Bücherei", 13.4, 52.5, """"wikidata":"Q1"""")
        for (local in listOf(false, true)) {
            http.on("/api/search/api") {
                HttpResponse(200, """{"type":"FeatureCollection","features":[$street,$known],"kind_word":true}""", local = local)
            }
            val places = if (local) {
                Geocoder(http, phoneAnswers = { true }) { language }.searchPlaces("bücherei", LngLat(9.18, 48.78), 14.0)
            } else {
                geocoder.preview(SuggestionKey("bücherei", LngLat(9.18, 48.78), 14.0, "de", "https://example.org"))
            }
            assertEquals(listOf("N3", "N4"), places.map { it.id })
        }
    }

    @Test
    fun `the far and own-language questions are asked from three letters, the airport from five`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        suspend fun asked(query: String): List<String> {
            http.requests.clear()
            geocoder.searchPlaces(query, near = amsterdam)
            return searches().map { it.kind() }.sorted()
        }
        assertEquals(listOf("local"), asked("K"))
        assertEquals(listOf("local"), asked("Kö"))
        assertEquals(listOf("local"), asked("  Kö  "))
        assertEquals(listOf("global", "local", "native"), asked("Köl"))
        assertEquals(listOf("global", "local", "native"), asked("Köln"))
        assertEquals(listOf("airports", "global", "local", "native"), asked("Kölne"))
    }

    @Test
    fun `station abbreviations are written out in every question`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        geocoder.searchPlaces("Köln Hbf", near = amsterdam)
        assertEquals(List(4) { "Köln Hauptbahnhof" }, searches().map { it.param("q") })
    }

    @Test
    fun `a language the index does not have is asked as default`() = runTest {
        http.on("/api/search/api", ::koelnerDom)
        language = "tr"
        geocoder.searchPlaces("Kölner Dom")
        geocoder.reverse(amsterdam)
        assertEquals(listOf("default", "default"), http.requests.map { it.param("lang") })
        for (known in listOf("de", "nl", "en", "fr", "es", "pl")) {
            language = known
            http.requests.clear()
            geocoder.searchPlaces("Kölner Dom")
            assertEquals(known, http.requests.single().param("lang"))
        }
    }

    @Test
    fun `an optional question that fails does not fail the search`() = runTest {
        http.on("/api/search/api") { request ->
            when (request.kind()) {
                "local" -> koelnerDom(request)
                "global" -> HttpResponse(500, "")
                "native" -> throw ApiException("timeout")
                else -> ok("<html>")
            }
        }
        val answer = geocoder.find("Kölner Dom", near = amsterdam)
        assertFalse(answer.complete)
        val results = answer.places
        // the local answer alone: what has both words in the name it is shown with comes first
        assertEquals("Kölner Dom - Zentralkasse", results[0].name)
        assertTrue(results.any { it.name == "Cologne Cathedral" })
        assertEquals(0L, currentTime)
    }

    @Test
    fun `show partial suggestions after 1,2 seconds but retry the missing matches on retyping`() = runTest {
        http.on("/api/search/api") { request ->
            if (request.kind() != "local") delay(30_000)
            koelnerDom(request)
        }
        val key = SuggestionKey("Kölner Dom", amsterdam, 12.0, "en", "https://example.org")
        val session = SuggestionSession { currentTime }
        suspend fun type() = session.cached(key.text) { key } ?: geocoder.find(key.text, key.center).let { answer ->
            session.remember(key, answer)
            answer.places
        }
        val results = type()
        assertEquals(1_200L, currentTime)
        assertEquals("Kölner Dom - Zentralkasse", results[0].name)
        assertTrue(results.any { it.name == "Cologne Cathedral" })
        http.on("/api/search/api", ::koelnerDom)
        assertEquals("Cologne Cathedral", type().first().name)
        assertEquals(8, searches().size)
        assertEquals("Cologne Cathedral", session.cached(key.text) { key }?.first()?.name)
    }

    @Test
    fun `optional answers within the deadline are used`() = runTest {
        http.on("/api/search/api") { request ->
            if (request.kind() != "local") delay(800)
            koelnerDom(request)
        }
        geocoder.searchPlaces("Kölner Dom", near = amsterdam)
        assertEquals(800L, currentTime)
    }

    @Test
    fun `the local question is waited for, and its failure is the search's`() = runTest {
        http.on("/api/search/api") { request ->
            if (request.kind() == "local") delay(5_000)
            koelnerDom(request)
        }
        assertEquals("Cologne Cathedral", geocoder.searchPlaces("Kölner Dom", near = amsterdam)[0].name)
        assertEquals(5_000L, currentTime)

        for (broken in listOf<suspend () -> HttpResponse>({ HttpResponse(503, "") }, { throw ApiException("no connection") }, { ok("<html>") })) {
            http.on("/api/search/api") { request -> if (request.kind() == "local") broken() else koelnerDom(request) }
            try {
                geocoder.searchPlaces("Kölner Dom", near = amsterdam)
                fail("expected an ApiException")
            } catch (_: ApiException) {
            }
        }
    }

    @Test
    fun `a long press asks what is within 300 m of the point`() = runTest {
        http.on("/api/search/reverse") { ok(fixture("search/reverse-koelner-dom-en.json")) }
        val place = geocoder.reverse(LngLat(6.958138, 50.9413038))
        assertEquals(
            listOf("lon" to "6.958138", "lat" to "50.941304", "limit" to "1", "lang" to "en", "radius" to "0.3"),
            http.requests.single().query,
        )
        assertEquals("Cologne Cathedral", place?.name)
        assertEquals("W4532022", place?.id)
    }

    @Test
    fun `more tags than one question takes go in several questions, nearest of all first`() = runTest {
        fun feature(name: String, id: Int, lon: Double) =
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[$lon,52.5]},"properties":{"name":"$name","osm_type":"N","osm_id":$id,"osm_key":"amenity","osm_value":"x"}}"""
        http.on("/api/search/reverse") { req ->
            val far = req.params("osm_tag").size == MAX_OSM_TAGS
            ok("""{"type":"FeatureCollection","features":[${if (far) feature("Far", 1, 13.42) else feature("Near", 2, 13.401)}]}""")
        }
        val tags = (1..20).map { "tourism:t$it" }
        val found = geocoder.findNearby(LngLat(13.4, 52.5), tags + tags.first(), 1.0, 50)
        assertEquals(listOf(MAX_OSM_TAGS, 4), http.to("/api/search/reverse").map { it.params("osm_tag").size }.sorted().reversed())
        assertEquals(listOf("Near", "Far"), found.places.map { it.name })
    }

    @Test
    fun `a place the index has twice is in the list once (its rows are keyed by it)`() = runTest {
        fun feature(lon: Double, value: String) =
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[$lon,51.05]},"properties":{"name":"Belfort","osm_type":"W","osm_id":107474536,"osm_key":"tourism","osm_value":"$value"}}"""
        http.on("/api/search/reverse") { ok("""{"type":"FeatureCollection","features":[${feature(3.7248, "attraction")},${feature(3.7249, "museum")}]}""") }
        val found = geocoder.findNearby(LngLat(3.72, 51.05), listOf("tourism:attraction"), 1.0, 50)
        assertEquals(listOf(3.7248), found.places.map { it.lngLat.lon })
        // and knows it is a museum too
        assertEquals(listOf("tourism=museum"), found.places.single().otherCategories)
    }

    @Test
    fun `keeps addresses starting with a digit in either street order`() = runTest {
        fun feature(id: Int, name: String, number: String = "12", street: String = "Rue Haute", country: String = "FR") =
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[3.06,50.63]},"properties":{$name"street":"$street","housenumber":"$number","countrycode":"$country","osm_type":"N","osm_id":$id,"osm_key":"shop","osm_value":"bakery"}}"""
        http.on("/api/search/reverse") { ok("""{"type":"FeatureCollection","features":[${feature(1, "")},${feature(2, "\"name\":\"7\",")},${feature(3, "", "12;14")},${feature(4, "", "36a", "1 Sierpnia", "PL")}]}""") }
        assertEquals(listOf("12 Rue Haute", "12 / 14 Rue Haute", "1 Sierpnia 36a"), geocoder.findNearby(LngLat(3.06, 50.63), listOf("shop:bakery"), 1.0, 50).places.map { it.name })
    }

    @Test
    fun `nothing near a point is no place`() = runTest {
        http.on("/api/search/reverse") { ok("""{"features":[],"type":"FeatureCollection"}""") }
        assertNull(geocoder.reverse(amsterdam))
        http.on("/api/search/reverse") { HttpResponse(500, "") }
        assertNull(geocoder.reverse(amsterdam))
        http.on("/api/search/reverse") { ok("<html>") }
        assertNull(geocoder.reverse(amsterdam))
    }

    @Test
    fun `places of a category are asked around a point, by their OSM tags`() = runTest {
        http.on("/api/search/reverse") { ok(fixture("search/nearby-pharmacies-en.json")) }
        val found = geocoder.nearby(LngLat(6.958138, 50.941304), listOf("amenity:pharmacy", "shop:chemist"), radiusKm = 1.0, limit = 6)

        val request = http.requests.single()
        assertEquals("6.958138", request.param("lon"))
        assertEquals("50.941304", request.param("lat"))
        assertEquals(1.0, request.param("radius")!!.toDouble(), 0.0)
        assertEquals("6", request.param("limit"))
        assertEquals("en", request.param("lang"))
        assertEquals(listOf("amenity:pharmacy", "shop:chemist"), request.params("osm_tag"))
        // nearest first, as the geocoder gives them
        assertEquals(
            listOf("Dom Apotheke", "Rossmann Express", "Apotheke im Hauptbahnhof", "dm", "dm", "Augustiner-Apotheke"),
            found.map { it.name },
        )
        assertEquals("amenity=pharmacy", found[0].category)
        assertEquals("node", found[0].osmType)
    }

    @Test
    fun `places named by a number only are left out of a category`() = runTest {
        // the recorded answer with the first pharmacy renamed to a house number
        val recorded = fixtureJson("search/nearby-pharmacies-en.json")
        val first = recorded.getValue("features").jsonArray[0].jsonObject
        val renamed = JsonObject(first + ("properties" to JsonObject(first.getValue("properties").jsonObject + ("name" to JsonPrimitive("12a")))))
        val features = kotlinx.serialization.json.JsonArray(listOf(renamed) + recorded.getValue("features").jsonArray.drop(1))
        http.on("/api/search/reverse") { ok(JsonObject(recorded + ("features" to features)).toString()) }
        val found = geocoder.nearby(amsterdam, listOf("amenity:pharmacy"))
        assertEquals(5, found.size)
        assertEquals("Rossmann Express", found[0].name)
    }

    @Test
    fun `a category that can't be looked up is an error, not an empty list`() = runTest {
        http.on("/api/search/reverse") { HttpResponse(502, "") }
        try {
            geocoder.nearby(amsterdam, listOf("amenity:pharmacy"))
            fail("expected an ApiException")
        } catch (_: ApiException) {
        }
    }

    @Test
    fun `the full entry of a place tapped on the map is the same OSM object near there`() = runTest {
        http.on("/api/search/api") { ok(fixture("search/lookup-cologne-cathedral-en.json")) }
        val tapped = Place(id = "W4532022", name = "Cologne Cathedral", lngLat = LngLat(6.958138, 50.941304), osmType = "way", osmId = 4532022)
        val full = geocoder.lookup(tapped)

        assertEquals(
            listOf(
                "q" to "Cologne Cathedral", "limit" to "15", "lang" to "en", "lon" to "6.95814", "lat" to "50.94130",
                "zoom" to "16", "location_bias_scale" to "0.1",
            ),
            http.requests.single().query,
        )
        assertEquals("Domkloster 4, 50667 Cologne, Germany", full?.address)
        assertEquals("https://www.koelner-dom.de/", full?.tags?.get("website"))

        // the treasury is in the answer too: the object counts, not the name
        val treasury = geocoder.lookup(tapped.copy(osmId = 38578888))
        assertEquals("Cologne Cathedral Treasury", treasury?.name)
        // a node of the same number is another object
        assertNull(geocoder.lookup(tapped.copy(osmType = "node")))
        assertNull(geocoder.lookup(tapped.copy(osmId = 1)))
    }

    @Test
    fun `asks for a chain only when told to, and a server without brands is no chain`() = runTest {
        val feature = """{"type":"Feature","geometry":{"type":"Point","coordinates":[10.0249,48.3903]},
            "properties":{"osm_type":"W","osm_id":1,"osm_key":"shop","osm_value":"furniture","name":"IKEA","city":"Ulm",
            "countrycode":"DE","extra":{"brand":"IKEA"}}}"""
        http.on("/api/search/api") { ok("""{"type":"FeatureCollection","features":[]}""") }
        http.on("/api/search/brand") { ok("""{"type":"FeatureCollection","features":[$feature]}""") }
        val near = LngLat(9.475, 48.155)
        val found = geocoder.find("ikea", near, 12.0, brands = true)
        assertEquals(BrandMatch("IKEA", "ikea", "shop=furniture"), found.brand)
        assertEquals("W1", found.places.firstOrNull()?.id)
        assertEquals("48.15500", http.to("/api/search/brand").single().param("lat"))
        // other searches (a tapped POI's name, the car screen) don't ask
        assertNull(geocoder.find("ikea", near, 12.0).brand)
        assertEquals(1, http.to("/api/search/brand").size)
        // two letters already name a chain ("dm")
        geocoder.find("dm", near, 12.0, brands = true)
        assertEquals("dm", http.to("/api/search/brand").last().param("q"))
        // Photon has no /brand: no chain, the suggestions still come
        http.on("/api/search/brand") { HttpResponse(404, "") }
        assertNull(geocoder.find("ikea", near, 12.0, brands = true).brand)
    }

    @Test
    fun `no chain when the city of that name is what was found`() = runTest {
        val city = """{"type":"Feature","geometry":{"type":"Point","coordinates":[7.01,51.45]},
            "properties":{"osm_type":"R","osm_id":3,"osm_key":"place","osm_value":"city","type":"city","name":"Essen"}}"""
        val store = """{"type":"Feature","geometry":{"type":"Point","coordinates":[9.2,48.8]},
            "properties":{"osm_type":"N","osm_id":2,"osm_key":"shop","osm_value":"supermarket","name":"Essen",
            "extra":{"brand":"Essen"}}}"""
        http.on("/api/search/api") { ok("""{"type":"FeatureCollection","features":[$city]}""") }
        http.on("/api/search/brand") { ok("""{"type":"FeatureCollection","features":[$store]}""") }
        val found = geocoder.find("Essen", LngLat(9.18, 48.78), 12.0, brands = true)
        assertNull(found.brand)
        assertEquals(listOf("R3"), ids(found.places))
    }

    @Test
    fun `a place without an OSM object can't be looked up, and is not asked for`() = runTest {
        assertNull(geocoder.lookup(Place(id = "pin", name = "Dropped pin", lngLat = amsterdam, isPin = true)))
        assertEquals(emptyList<Request>(), http.requests)
    }

    @Test
    fun `a short plus code's town is the town, not a café of that name nearer by`() {
        val cafe = Place(id = "c", name = "Amsterdam", lngLat = LngLat(13.4, 52.5), kind = "house")
        val city = Place(id = "a", name = "Amsterdam", lngLat = amsterdam, kind = "city")
        assertEquals(city, firstSettlement(listOf(cafe, city)))
        assertEquals(cafe, firstSettlement(listOf(cafe)))
        assertNull(firstSettlement(emptyList()))
    }
}
