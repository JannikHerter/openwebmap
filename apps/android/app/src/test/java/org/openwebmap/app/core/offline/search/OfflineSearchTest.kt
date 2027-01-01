package org.openwebmap.app.core.offline.search

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.data.OfflineSearchDb
import org.robolectric.RobolectricTestRunner
import java.io.File
import kotlin.random.Random

/**
 * The phone's search over a real region file: `fixtures/offline/tuebingen-mitte.search.sqlite`,
 * cut by `geocoder offline` from the Photon dumps of 2026-11-15 (Tübingen's old town, 1,503
 * places) with Wikipedia's texts (see fixtures/README.md).
 */
@RunWith(RobolectricTestRunner::class)
class OfflineSearchTest {
    private val fixture = File("src/test/resources/fixtures/offline/tuebingen-mitte.search.sqlite")
    private val opened = ArrayList<OfflineSearchDb>()

    private fun open(file: File = fixture): OfflineSearch = OfflineSearch(RegionIndex(OfflineSearchDb(file).also { opened += it }))

    private val region by lazy { open() }
    private val geocoder by lazy { OfflineGeocoder { listOf(region) } }

    @After
    fun close() = opened.forEach { it.close() }

    private fun ask(path: String, vararg query: Pair<String, String>): List<JsonObject> {
        val answer = geocoder.answer(path, query.toList())
        assertEquals(answer.body, 200, answer.status)
        val top = Json.parseToJsonElement(answer.body).jsonObject
        assertEquals("FeatureCollection", top["type"]?.jsonPrimitive?.content)
        return top["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
    }

    private fun JsonObject.s(k: String) = this[k]?.jsonPrimitive?.content

    private val marktplatz = "lon" to "9.0536"
    private val marktplatzLat = "lat" to "48.5203"

    @Test
    fun `finds a place by its name, and while it is being typed`() {
        val full = ask("/api", "q" to "Stiftskirche", marktplatz, marktplatzLat)
        assertEquals("Stiftskirche St. Georg", full.first().s("name"))
        assertEquals("W", full.first().s("osm_type"))
        assertEquals("29274390", full.first().s("osm_id"))
        assertEquals("Münzgasse", full.first().s("street"))
        assertEquals("Tübingen", full.first().s("city"))
        assertEquals("Deutschland", ask("/api", "q" to "Stiftskirche", "lang" to "de").first().s("country"))
        // a word being typed is a prefix
        assertEquals("Stiftskirche St. Georg", ask("/api", "q" to "Stiftsk", marktplatz, marktplatzLat).first().s("name"))
        // an alternative name finds the place too
        assertTrue(ask("/api", "q" to "Trapp Apotheke").any { it.s("osm_id") == "792998599" })
    }

    @Test
    fun `a translated result keeps the name on the local sign`() {
        val hit = ask("/api", "q" to "Petrosawodsk", "lang" to "en").first()
        assertEquals("Petrosawodsk Monument", hit.s("name"))
        assertEquals("Petrosawodsk-Denkmal", hit.s("local_name"))
        assertFalse("local_name" in ask("/api", "q" to "Petrosawodsk", "lang" to "de").first())
    }

    @Test
    fun `finds an address with its house number`() {
        val hit = ask("/api", "q" to "Münzgasse 32", marktplatz, marktplatzLat).first()
        assertEquals("Münzgasse", hit.s("street"))
        assertEquals("32", hit.s("housenumber"))
        // … also with the city and postcode in it, in another order
        val again = ask("/api", "q" to "72070 Tübingen, Münzgasse 32").first()
        assertEquals("32", again.s("housenumber"))
        assertEquals("Münzgasse", again.s("street"))
        // a sub-number ("9/1"): the query's words split at the slash
        assertEquals("9/1", ask("/api", "q" to "Münzgasse 9/1 Tübingen").first().s("housenumber"))
        // a range of numbers ("4-6"), as OSM writes it and by a number it covers that the street
        // has no house of its own for
        assertEquals("4-6", ask("/api", "q" to "Marktgasse 4-6 Tübingen").first().s("housenumber"))
        assertEquals("4-6", ask("/api", "q" to "Marktgasse 6 Tübingen").first().s("housenumber"))
        // the readings of "7/12" don't crowd out 12 as the number of a street named "Straße 7"
        fun readings(q: String) = hnReadings(QueryWords.of(q), AddressRules.BEFORE)
        assertTrue(readings("Straße 7 12 13059 Berlin").any { it.second == "12" && "7" in it.third })
        // nor do those of two years in the name, each also read as a postcode
        assertTrue(readings("Allée de la Jeunesse Sacrifiée 1940-1945 22A Alzingen").any { it.second == "22a" && "1945" in it.third })
        assertTrue(readings("Rue du 9 mai 1944 50B 5880 Hesperange").any { it.second == "50b" && "1944" in it.third })
    }

    @Test
    fun `finds a house by street, number and postcode when it has another town`() {
        fun first(q: String) = ask("/api", "q" to q).firstOrNull()?.let { "${it.s("street")} ${it.s("housenumber")}" }
        assertEquals("Münzgasse 32", first("Münzgasse 32, 72070 Unterstadt"))
        assertEquals("Münzgasse 32", first("72070 Unterstadt, Münzgasse 32"))
        // (it has another postcode)
        assertTrue(ask("/api", "q" to "Münzgasse 32, 10115 Unterstadt").none { it.s("housenumber") == "32" })
    }

    @Test
    fun `an address says its street's other names`() {
        val hit = ask("/api", "q" to "Kleine Reutlinger Straße 16", marktplatz, marktplatzLat).first()
        assertEquals("Reutlinger Straße", hit.s("street"))
        assertEquals("16", hit.s("housenumber"))
        assertEquals(listOf("Kleine Reutlinger Straße"), hit["street_names"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertFalse("street_names" in ask("/api", "q" to "Münzgasse 32", marktplatz, marktplatzLat).first())
    }

    @Test
    fun `finds a house whose city is not its street's by street, number and city`() {
        // search.rs `house_whose_city_is_not_its_streets`: the shop and the house next to it have
        // Rollingen as their city, the street Mersch (a hidden street of their own), and the
        // town has more streets with house numbers and every word of the query in their
        // address than the house-number pool keeps
        val file = File("src/test/resources/fixtures/offline/hn-city.search.sqlite")
        val local = OfflineGeocoder { listOf(open(file)) }
        for ((q, id) in listOf(
            "Rue de Luxembourg 187, Rollingen" to "2001",
            "Rue de Luxembourg 187 Rollingen" to "2001",
            "Rue de Luxembourg 189, Rollingen" to "2002",
            "Rue de Luxembourg 187" to "2001",
        )) {
            val answer = local.answer("/api", listOf("q" to q, "lang" to "fr"))
            assertEquals(answer.body, 200, answer.status)
            val first = Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.first()
            assertEquals(q, id, first.jsonObject["properties"]!!.jsonObject.s("osm_id"))
        }
    }

    @Test
    fun `the nearest in the country comes before what is called so far away`() {
        // search.rs `the_nearest_in_the_country`: doctors 3 to 75 km away, others called just "HNO"
        // near Berlin, villages in Slovakia and Czechia whose name begins so
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/country.search.sqlite"))) }
        fun ids(q: String, lon: String = "9.7", lat: String = "48.3"): List<String?> {
            val query = listOf("q" to q, "lon" to lon, "lat" to lat, "zoom" to "16", "location_bias_scale" to "0.3", "limit" to "8")
            val answer = local.answer("/api", query)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray
                .map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        assertEquals(setOf("1", "2", "3", "4", "5"), ids("hno").take(5).toSet())
        assertEquals("103", ids("Hnojné 3").first())
        // nothing in the city the query names is too far away, also with the city in its own name
        assertEquals(listOf("302", "300"), ids("aok kiel").take(2))
        // the village, not the stop in it
        assertEquals("303", ids("il-marsa").first())
        // the cinemas around the map, not the sight and the suburb called just "Kino" far away
        assertEquals(setOf("500", "501"), ids("kino").take(2).toSet())
        // … and the answer says that it is a kind of place, as the server's does
        fun saysKind(q: String) = "kind_word" in Json.parseToJsonElement(local.answer("/api", listOf("q" to q)).body).jsonObject
        assertTrue(saysKind("Kino"))
        assertFalse(saysKind("Kino Saulgau"))
        assertEquals("507", ids("biblioteka").first())
        // … and not a town abroad that is called so, only one in the map's own country
        assertEquals("505", ids("radnice").first())
        assertEquals("504", ids("radnice", "14.4", "50.1").first())
        // … or may still be being typed
        assertEquals("508", ids("berge").first())
        // one of the kind before what is only called so
        assertEquals("510", ids("airport").first())
        assertEquals("513", ids("kirche").first())
        // the castle around, not the best known one, nor the better known streets, nor the village called so
        assertEquals("731", ids("burg", "9.47", "48.15").first())
        // … from 200 km away both castles, the streets are as far
        assertEquals(setOf("731", "732"), ids("burg", "9.47", "46.5").take(2).toSet())
        // the nearer one of the kind, wherever the word is in its name
        assertEquals(listOf("517", "516"), ids("krankenhaus", "9.47", "48.15").take(2))
    }

    @Test
    fun `a doctor in another region puts off the far villages that only begin so`() {
        // the map near the doctors, as in their region …
        val country = open(File("src/test/resources/fixtures/offline/country.search.sqlite"))
        fun typed(lon: Double, lat: Double) = SearchParams(q = "hno", bias = lon to lat, zoom = 16, scale = 0.3, limit = 50, home = "de")
        val doctors = country.begin(typed(9.7, 48.3))
        // … and with none within 75 km, as in the villages'
        fun scores(calledNear: Boolean): Map<String?, Double> {
            val begun = country.begin(typed(10.0, 49.9))
            assertFalse(begun.calledNear)
            return begun.finish(typo = false, foundStreet = false, calledNear).associate { country.index.info(it.target.doc)?.osm to it.score }
        }
        val alone = scores(false)
        val other = scores(doctors.calledNear)
        for (village in 400..409) assertTrue(other.getValue("N$village") < alone.getValue("N$village") - 0.2)
        for (doctor in 200..209) assertEquals(alone.getValue("N$doctor"), other.getValue("N$doctor"), 1e-9)
    }

    @Test
    fun `the street in the town typed comes before another town's house with the number`() {
        // search.rs `a_street_without_the_number_in_the_town_typed`: a village's district is called
        // like the town, whose street of the same name lacks the number
        val file = File("src/test/resources/fixtures/offline/other-town.search.sqlite")
        val local = OfflineGeocoder { listOf(open(file)) }
        fun ids(q: String): List<String?> {
            val answer = local.answer("/api", listOf("q" to q))
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray
                .map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        for ((q, id) in listOf(
            "Gartenstraße 17 Tübingen" to "10",
            "Gartenstraße 17, 72074 Tübingen" to "10",
            "Gartenstraße 16 Tübingen" to "11",
            // half of a double number
            "Gartenstraße 31 Tübingen" to "13",
            "Lindenweg 5 Tübingen" to "30",
            "Gartenstr. 17 Tübingen" to "10",
            // (not the village's number 17, once its 18 comes after the street)
            "Straße 17 Juni 18 Tübingen" to "90",
            "Straße 17 Juni 16 Tübingen" to "91",
            // the village's postcode, its name, the district's whole name
            "Gartenstraße 17, 72119 Tübingen" to "21",
            "Gartenstraße 17 Ammerbuch" to "21",
            "Gartenstraße 17 Landkreis Tübingen" to "21",
            // a house in the town itself, whatever a street's name has of the words
            "St. Georgen 7 Tübingen" to "61",
            // no street typed: the one that begins like the town, not any street there
            "9 Tübingen" to "71",
            // the house is on a street of the town that goes on into the village
            "Talweg 6 Tübingen" to "83",
            // the town has no such street, or it ends long before that number
            "Mühlgasse 4 Tübingen" to "51",
            "Gartenstraße 300 Tübingen" to "23",
            "Kirchstr. 5 Tübingen" to "102",
            "Schulstr. 9 Tübingen" to "110",
        )) {
            assertEquals(q, id, ids(q).first())
        }
        assertEquals(listOf("10", "21"), ids("Gartenstraße 17 Tübingen").take(2))
    }

    @Test
    fun `a dash after the house number`() {
        // search.rs `a_dash_after_the_house_number`: "13-ZW" is one number, "5-Köln" a number and a town
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/number-addition.search.sqlite"))) }
        for ((q, houses) in listOf(
            "Hoofdstraat 13-A, Haarlem" to listOf("12"),
            "Hoofdstraat 13-ae, Haarlem" to listOf("14"),
            "Hoofdstraat 13-OE2, Haarlem" to listOf("15"),
            "Hoofdstraat 13-UE, Haarlem" to listOf("16"),
            "Hoofdstraat 13AE, Haarlem" to listOf("17"),
            "Hoofdstraat nr. 13-AE, Haarlem" to listOf("14"),
            "Hauptstraße 5-Koeln" to listOf("31"),
            "Hoofdstraat 13-ZW, Haarlem" to listOf("13"),
            "Hoofdstraat 13 Haarlem" to listOf("11"),
            "Hauptstraße 5-Köln" to listOf("31"),
            "Haubtstraße 5-Köln" to listOf("31"),
            "Haubtstraße 5-Köln 50667" to listOf("31"),
            "Hauptstraße 5-Kolx" to listOf("31"),
            // (Lille has a Rue Haute without any house number)
            "Rue Haute 13-Parix" to listOf("51"),
            "Rue Haute 13-Parix, France" to listOf("51"),
            "Rue Haute 13-Parix, FR" to listOf("51"),
            // France's "bis", which the map writes without the dash, and which counts as the number alone where there is none
            "Rue Haute 13-bis Paris" to listOf("52"),
            "Rue Haute 15-bis Paris" to listOf("53"),
            // a number that isn't there: none of another town, nor the number alone of a street elsewhere
            "Hauptstraße 9-Köln" to emptyList(),
            "Rue Haute 13-Köln" to emptyList(),
            "Hoofdstraat 15-HS, Haarlem" to emptyList(),
            // (Haren's street has no numbers, Haaren's has this one)
            "Hoofdstraat 13-ZW, Haren" to emptyList(),
            "Haren Hoofdstraat 13-ZW" to emptyList(),
            "Hoofdstraat 13-ZW, Haaren" to listOf("81"),
            "Kerkstraat 13-ZW, Haren" to emptyList(),
        )) {
            val answer = local.answer("/api", listOf("q" to q))
            assertEquals(answer.body, 200, answer.status)
            val found = Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
            assertEquals(q, houses, found.filter { it.s("type") == "house" }.map { it.s("osm_id") })
        }
        // the town's street that lacks the number is shown instead
        for ((q, street) in mapOf("Hoofdstraat 13-ZW, Haren" to "70", "Haren Hoofdstraat 13-ZW" to "70", "Kerkstraat 13-ZW, Haren" to "90", "Hoofdstraat 13-ZW, Hare" to "70")) {
            val answer = local.answer("/api", listOf("q" to q))
            val found = Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
            assertEquals(q, street, found.firstOrNull()?.s("osm_id"))
        }
    }

    @Test
    fun `a town before the province of its name`() {
        // search.rs `a_town_before_the_province_of_its_name`
        val region = open(File("src/test/resources/fixtures/offline/towns-and-areas.search.sqlite"))
        val local = OfflineGeocoder { listOf(region) }
        fun ids(q: String, vararg at: Pair<String, String>): List<String?> {
            val answer = local.answer("/api", listOf("q" to q) + at)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray
                .map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        val views = listOf(
            emptyArray(),
            arrayOf("lat" to "43.77", "lon" to "11.25", "zoom" to "4"),
            arrayOf("lat" to "43.77", "lon" to "11.25", "zoom" to "12"),
            arrayOf("lat" to "43.47", "lon" to "10.68", "zoom" to "12", "location_bias_scale" to "0.3"),
        )
        for (at in views) {
            assertEquals(listOf("2", "1"), ids("Pisa", *at))
            assertEquals(listOf("5", "4"), ids("Konya", *at))
            assertEquals(listOf("6", "7"), ids("Toscana", *at))
            assertEquals(listOf("9"), ids("Trieste", *at))
            assertEquals(listOf("10", "11"), ids("Molise", *at))
            assertEquals(listOf("13", "12"), ids("Isernia", *at))
            assertEquals(listOf("13", "12"), ids("Isernua", *at))
            assertEquals(listOf("14"), ids("Malta", *at))
        }
        assertEquals(listOf("1"), ids("Pisa", "layer" to "county"))
    }

    @Test
    fun `a village that the address does not have is typed`() {
        // search.rs `addresses_with_a_village_the_address_does_not_have`: Steenhuffel is a village of Londerzeel
        val region = open(File("src/test/resources/fixtures/offline/near-village.search.sqlite"))
        val local = OfflineGeocoder { listOf(region) }
        fun places(q: String, vararg at: Pair<String, String>, of: OfflineGeocoder = local): List<JsonObject> {
            val answer = of.answer("/api", listOf("q" to q) + at)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
        }
        for ((q, id) in listOf(
            "Hendolfstraat 15 Steenhuffel" to "11",
            "Hendolfstraat 15, Steenhuffel" to "11",
            "15 Hendolfstraat Steenhuffel" to "11",
            "Steenhuffel, Hendolfstraat 15" to "11",
            "Hendolfstraat 15 Heilige Kruis" to "21",
            "15 Hendolfstraat Heilige Kruis" to "21",
            // the town that the address has, whose street lacks the number: not the next town's house
            "Hendolfstraat 99 Londerzeel" to "10",
            // a number that the house has in another form
            "Hendolfstraat 61-63 Steenhuffel" to "13",
            "Hendolfstraat 71-73 Steenhuffel" to "14",
            // a number that looks like a postcode
            "Hendolfstraat 1840 Steenhuffel" to "15",
            "Steenhuffel, Hendolfstraat 1840" to "15",
            "1840 Hendolfstraat, Steenhuffel" to "9",
            "1840 Londerzeel" to "9",
            "1840 Steenhuffel" to "9",
            // the town's street without the second s, and with it in the next town
            "Vooruitgangsstraat 21 Harelbeke" to "51",
            // the next town's street is nearer than that of the village's own town
            "Dorpsstraat 103 Zandvoorde" to "71",
            "Statiestraat 88 Wakken" to "111",
        )) {
            assertEquals(q, id, places(q).firstOrNull()?.s("osm_id"))
        }
        // whatever the map shows
        assertEquals("11", places("Hendolfstraat 15 Steenhuffel", "lat" to "51.0", "lon" to "5.3", "zoom" to "14").first().s("osm_id"))
        // a search of some layers doesn't see the town's street, which has every word and lacks the number
        assertTrue(places("Hendolfstraat 99 Londerzeel", "layer" to "house").isEmpty())
        // two villages of one name, in two countries
        for ((lat, lon, id) in listOf(Triple("51.36", "4.5", "91"), Triple("51.36", "4.52", "91"), Triple("51.5", "5.98", "101"))) {
            assertEquals(id, places("Kapelstraat 3 Heide", "lat" to lat, "lon" to lon, "zoom" to "12").first().s("osm_id"))
        }
        // another region has a town of the village's name with this street, without the number: not the house near the village
        val other = open(File("src/test/resources/fixtures/offline/near-village-2.search.sqlite"))
        for (both in listOf(listOf(region, other), listOf(other, region))) {
            assertEquals("120", places("Statiestraat 88 Wakken", of = OfflineGeocoder { both }).first().s("osm_id"))
            assertEquals("121", places("Statiestraat 90 Wakken", of = OfflineGeocoder { both }).first().s("osm_id"))
            assertEquals("51", places("Vooruitgangsstraat 21 Harelbeke", of = OfflineGeocoder { both }).first().s("osm_id"))
        }
        // the only number 77 is far from the village, the only 33 on a street of another name
        for (q in listOf("Hendolfstraat 77 Steenhuffel", "Hendolfstraat 33 Steenhuffel")) {
            assertTrue(q, places(q).none { it.s("type") == "house" })
        }
    }

    @Test
    fun `the municipality of a village is typed`() {
        // search.rs `the_municipality_of_a_village_is_typed`: Ougrée is a village of Seraing, Jambes one of Namur, which
        // is a province too
        val file = File("src/test/resources/fixtures/offline/municipality.search.sqlite")
        val local = OfflineGeocoder { listOf(open(file)) }
        fun ids(q: String): List<String?> {
            val answer = local.answer("/api", listOf("q" to q))
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray
                .map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        for ((q, id) in listOf(
            "Rue de Boncelles 84 Seraing" to "1",
            "Rue de Fraigneux 84 Seraing" to "2",
            "Rue Abel 11 Morlanwelz" to "3",
            "Rue Abel 11 Morlanwelz-Mariemont" to "3",
            "Rue Abel Hélin 11 Morlanwelz" to "4",
            // the province isn't the town
            "Rue du Pont 3 Namur" to "5",
            "Rue Basse 7 Dinant" to "8",
            "Rue Neuve 2 Espierres-Helchin" to "10",
            "Rue Haute 1 Seraing" to "12",
            "Rue Haute 1 Ougrée" to "11",
            "Rue Longue 9 Seraing" to "13",
            "Rue Longue 9 Ougrée Seraing" to "13",
            "Rue de Dave 4 Namur" to "15",
            "Rue Basse 5 Namur" to "54",
            "Rue Basse 5 Namur Namur" to "54",
            "Rue Basse 5, Namur, Namur, Belgique" to "54",
            "Rue Courte Namur" to "43",
            "Kremsbrücke 8 Krems in Kärnten" to "55",
            // a town's name alone is the town
            "Wavre-Sainte-Catherine" to "30",
            "Sint-Katelijne-Waver" to "30",
        )) {
            assertEquals(q, id, ids(q).first())
        }
        // the village's house, the town's street, another town's house
        assertEquals(listOf("47", "46", "49"), ids("Rue Grande 9 Namur").take(3))
    }

    @Test
    fun `a postcode in two halves comes before the houses of its numbers`() {
        // search.rs `a_postcode_in_two_halves_before_the_houses_of_its_numbers`
        val region = open(File("src/test/resources/fixtures/offline/postcode-halves.search.sqlite"))
        val local = OfflineGeocoder { listOf(region) }
        fun found(vararg asked: Pair<String, String>): List<JsonObject> {
            val answer = local.answer("/api", asked.toList())
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
        }
        fun first(q: String) = found("q" to q).first().let { it.s("housenumber") ?: it.s("name") }
        for ((q, wanted) in listOf(
            "407 11 Děčín" to "407 11",
            "Decin 407 11" to "407 11",
            // while the town is being typed
            "407 11 Děč" to "407 11",
            // the house with its postcode, and one where the postcode isn't
            "Zvole 252, 252 45" to "252",
            "Děčín 11" to "11",
            "110 00 Zvole" to "110",
        )) {
            assertEquals(q, wanted, first(q))
        }
        // the same postcode in another town: the one nearer to the map stays the first
        for ((lat, towns) in listOf("50.15" to listOf("Praha", "Pramanta"), "50.9" to listOf("Pramanta", "Praha"))) {
            val places = found("q" to "110 00 Pra", "lon" to "14.2", "lat" to lat, "zoom" to "12")
            assertEquals(lat, towns, places.take(2).map { it.s("city") })
            assertEquals(lat, listOf("110 00", "110 00", null), places.take(3).map { it.s("name") })
        }
    }

    @Test
    fun `a postcode with the area around it, and a house before its street`() {
        // search.rs `a_postcode_with_a_place_around_it` and `a_house_before_its_street_in_other_words`
        val region = open(File("src/test/resources/fixtures/offline/postcode-area.search.sqlite"))
        val local = OfflineGeocoder { listOf(region) }
        fun ids(q: String): List<String?> {
            val answer = local.answer("/api", listOf("q" to q))
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        assertEquals(listOf("2", "1"), ids("7321 Vejle Kommune").take(2))
        // the postcode names another village, but the house 11 here has it (and not the same number in Sweden)
        assertEquals(listOf("7", "6"), ids("294 11 Loukov").take(2))
        for ((q, wanted) in listOf(
            "Vejle Kommune" to "1",
            // the village has this postcode itself
            "35750 Saint-Gonlay" to "4",
            "Loukov 11, 294 11" to "6",
            "Loukov 1329, 294 11" to "8",
            // a street with its postcode
            "Dlouhá 110 00" to "14",
            // the street is "St. Lorenzen", its houses say "Sankt Lorenzen"
            "St. Lorenzen im Lesachtal 71, Sankt Lorenzen im Lesachtal" to "11",
            "Sankt Lorenzen im Lesachtal 71" to "11",
            "St. Lorenzen im Lesachtal" to "10",
            // not number 5 of the Plaza Mayor
            "Calle Mayor 5, Madrid" to "16",
        )) {
            assertEquals(q, wanted, ids(q).first())
        }
    }

    @Test
    fun `the letters of the canton behind a town, and a street without house numbers`() {
        // search.rs `letters_of_the_canton_behind_a_town`: the houses' town is "Reinach AG", their street's Reinach
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/canton-letters.search.sqlite"))) }
        for ((q, id) in listOf(
            "Hauptstrasse 11 Reinach AG" to "10",
            "Hauptstrasse Reinach AG" to "1",
            "Hauptstrasse 10 Reinach AG" to "1",
            "Hauptstrasse 10 Reinach Aargau" to "1",
            "Hauptstr. 10 Reinach AG" to "1",
            // the hamlet, not Wyssbachstrasse
            "Wyssbach 997 Reinach" to "8",
            "Hauptstrasse 10, 5734 Reinach AG" to "1",
            "Hauptstrasse 9999 Reinach (AG)" to "1",
            "Hauptstrasse 10 Reinach BL" to "2",
            "Hauptstrasse 12 Reinach BL" to "20",
            // (not the 12 in Basel-Landschaft)
            "Hauptstrasse 12 Basel BS" to "7",
            "Bahnhofstrasse 999 Brugg AG" to "4",
            "Oxnerweg 15 Mauren FL" to "60",
            "Oxnerweg 99 Mauren FL" to "6",
        )) {
            val answer = local.answer("/api", listOf("q" to q))
            assertEquals(answer.body, 200, answer.status)
            val found = Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray
            assertEquals(q, id, found.firstOrNull()?.jsonObject?.get("properties")?.jsonObject?.s("osm_id"))
        }
        // (7/12 may be the house number, but the street isn't Strasse 89)
        val found = Json.parseToJsonElement(local.answer("/api", listOf("q" to "Strasse 7 12 Reinach")).body)
        assertEquals(listOf("71"), found.jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") })
    }

    @Test
    fun `distant shop does not hide a nearby sight spelled almost the same`() {
        // e2e_tests.rs `distant_shop_does_not_hide_a_nearby_sight_spelled_almost_the_same`
        val region = open(File("src/test/resources/fixtures/offline/sights-and-stops.search.sqlite"))
        val local = OfflineGeocoder { listOf(region) }
        fun ids(q: String, at: List<Pair<String, String>>): List<String?> {
            val answer = local.answer("/api", listOf("q" to q, "lang" to "en", "location_bias_scale" to "0.3") + at)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        fun at(lon: Double, lat: Double, zoom: Int) = listOf("lon" to "$lon", "lat" to "$lat", "zoom" to "$zoom")
        val berlin = at(13.405, 52.52, 14)
        val q = "checkpoint charly"
        assertEquals(listOf("10", "11"), ids(q, berlin))
        assertEquals(listOf("12", "13"), ids("Zugspite", at(10.99, 47.48, 14)))
        assertEquals(listOf("14", "15", "16"), ids("mini europa", at(4.352, 50.847, 14)))
        for (bias in listOf(emptyList(), at(9.99, 53.55, 14), at(13.405, 52.52, 8))) {
            assertEquals("$bias", listOf("11"), ids(q, bias))
        }
        assertEquals(listOf("11"), ids("checkpoint charly hamburg", berlin))
        assertEquals(listOf("11"), ids(q, berlin + ("osm_tag" to "shop")))
        assertEquals(listOf("11"), ids(q, berlin + ("layer" to "house")))

        // Another region supplied a strong match. Only a distant one allows the local lookup.
        // Keep one spelling suggestion, even with a station of the same name.
        fun nearby(onlyDistant: Boolean): List<String> {
            val pending = region.begin(SearchParams("Brandenburgr Tor", 13.385 to 52.516, 14))
            assertFalse(pending.strong)
            assertTrue(pending.onlyDistant)
            return pending.finish(typo = false, foundStreet = false, calledNear = false, onlyDistant = onlyDistant)
                .mapNotNull { region.index.info(it.target.doc)?.osm }
        }
        assertEquals(listOf("N1"), nearby(true))
        assertEquals(emptyList<String>(), nearby(false))
    }

    @Test
    fun `a sight before its stops in the town typed`() {
        // e2e_tests.rs `a_sight_before_its_stops_in_the_town_typed`
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/sights-and-stops.search.sqlite"))) }
        val near = listOf("lat" to "52.517", "lon" to "13.388", "zoom" to "12", "location_bias_scale" to "0.3")
        fun ids(q: String, lang: String, at: List<Pair<String, String>>): List<String?> {
            val answer = local.answer("/api", listOf("q" to q, "lang" to lang) + at)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        fun first(q: String, lang: String, at: List<Pair<String, String>>) = ids(q, lang, at).first()
        for (at in listOf(emptyList(), near)) {
            for (q in listOf("Brandenburger Tor", "Brandenburger Tor Berlin", "Brandenburger Tor, Berlin")) {
                assertEquals("$q $at", "1", first(q, "de", at))
            }
            assertEquals("$at", "1", first("Brandenburg Gate Berlin", "en", at))
        }
        // the station before its entrance, which is nearer
        val found = ids("Brandenburger Tor Berlin", "de", near)
        assertTrue("$found", "9" in found && found.indexOf("2") in 0..<found.indexOf("9"))
        assertEquals("4", first("Aldi Berlin", "de", near))
        assertEquals("6", first("Hauptstraße Berlin", "de", near))
    }

    @Test
    fun `a sight named with its town`() {
        // e2e_tests.rs a_sight_named_with_its_town
        val index = open(File("src/test/resources/fixtures/offline/sight-town.search.sqlite"))
        val local = OfflineGeocoder { listOf(index) }
        fun ids(q: String, vararg filters: Pair<String, String>): List<String?> {
            val answer = local.answer("/api", listOf("q" to q, "lang" to "en") + filters)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        assertEquals("1", ids("Belfry of Bruges").first())
        assertEquals("2", ids("Royal Palace of Brussels").first())
        assertEquals("3", ids("Royal Palace of Laeken").first())
        assertEquals("4", ids("Berlin TV Tower").first())
        assertEquals(listOf("5", "6"), ids("Vianden Castle"))
        assertEquals("5", ids("Castle of Vianden").first())
        assertFalse("1" in ids("Belfry of Brussels"))
        assertFalse("1" in ids("Belfry of Bruges", "bbox" to "4,50,5,51"))
    }

    @Test
    fun `streets by their names abroad`() {
        // e2e_tests.rs `streets_by_their_names_abroad`
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/street-names.search.sqlite"))) }
        fun ids(q: String, lang: String, vararg more: Pair<String, String>): List<String?> {
            val (lat, lon) = if ("Rustaveli" in q) "41.7" to "44.8" else "37.977" to "23.726"
            val answer = local.answer("/api", listOf("q" to q, "lat" to lat, "lon" to lon, "zoom" to "14", "lang" to lang) + more)
            assertEquals(answer.body, 200, answer.status)
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        }
        for (lang in listOf("en", "de", "default")) {
            // before the theatre and the café on it
            for (q in listOf("Rustaveli Avenue", "Rustaveli Avenue, Tbilisi", "Shota Rustaveli Avenue")) {
                assertEquals("$q, $lang", "1", ids(q, lang).firstOrNull())
            }
            assertEquals(lang, "8", ids("Kifisias Avenue", lang).firstOrNull())
            // it is only called Αδριανού; a café on it is "Street Coffee". A station's entrance and a bus
            // stop next to the map (highway=bus_stop, no street) have just the name typed, a street 9 km
            // away has "Street" in a longer name: they don't end the search
            val found = ids("Adrianou Street", lang)
            assertEquals("$lang: $found", "5", found.firstOrNull { it !in listOf("7", "12", "14") })
            assertTrue("$lang: $found", "6" in found && "12" in found)
            // and of the streets both, though Malta's "St." for "Street" finds the far one a second time
            assertEquals(lang, listOf("5", "14"), ids("Adrianou Street", lang, "layer" to "street"))
            // without "Street" the search also finds a restaurant, a longer name and one 55 km away
            val without = ids("Adrianou", lang)
            assertTrue("$lang: $without", without.containsAll(listOf("5", "9", "10", "11")))
            assertTrue("$lang: $found", listOf("9", "10", "11").none { it in found })
            assertEquals(lang, "6", ids("Street Coffee", lang).firstOrNull())
            // the start of "Coffee", though "C" is short for "Calle" in Spain
            assertEquals(lang, "6", ids("Adrianou C", lang).firstOrNull())
        }
    }

    @Test
    fun `finds a street typed as one word written apart, after the same name as typed`() {
        val hit = ask("/api", "q" to "Hechingerstraße", marktplatz, marktplatzLat).first()
        assertEquals("Hechinger Straße", hit.s("name"))
        // … while it is being typed, and with the abbreviation
        assertEquals("Hechinger Straße", ask("/api", "q" to "hechingerstra", marktplatz, marktplatzLat).first().s("name"))
        assertEquals("Hechinger Straße", ask("/api", "q" to "hechingerstr", marktplatz, marktplatzLat).first().s("name"))
        // … and abbreviated with a comma and the city, when nothing matches as typed
        assertEquals("Hechinger Straße", ask("/api", "q" to "Hechingerstr., Tübingen", marktplatz, marktplatzLat).first().s("name"))
        assertEquals("Reutlinger Straße", ask("/api", "q" to "Reutlingerstraße").first().s("name"))
        // a name as typed stays first
        assertEquals("Mauerstraße", ask("/api", "q" to "Mauerstraße", marktplatz, marktplatzLat).first().s("name"))
    }

    @Test
    fun `street words written apart, as search rs splits them`() {
        // (the search trims the query: its last word is always being typed; the helper takes both)
        fun split(s: String) = splitStreetWords(QueryWords.of(s), !s.endsWith(' '), false)?.first?.words?.joinToString(" ")
        assertEquals("rastatter strasse", split("Rastatterstraße"))
        assertEquals("rastatter strasse", split("Rastatterstraße "))
        assertEquals("rastatter strasse 5", split("Rastatterstraße 5"))
        assertEquals("frankfurter allee berlin", split("Frankfurterallee Berlin"))
        assertEquals("kolner weg", split("Kölnerweg"))
        assertEquals("frankfurter landstrasse", split("Frankfurterlandstraße"))
        assertEquals("bremer heerstrasse", split("Bremerheerstraße"))
        // the abbreviation of a complete word when nothing matched well as typed
        assertEquals("rastatter str 7", splitStreetWords(QueryWords.of("Rastatterstr 7"), true, true)?.first?.words?.joinToString(" "))
        assertEquals("frankfurter landstr 12", splitStreetWords(QueryWords.of("Frankfurterlandstr 12"), true, true)?.first?.words?.joinToString(" "))
        assertEquals("frankfurter landstr", split("Frankfurterlandstr"))
        // a complete street word as a whole word, the one being typed as a prefix
        assertEquals(listOf(listOf(" rastatter strasse "), listOf(" kolner weg")), splitStreetWords(QueryWords.of("Rastatterstraße Kölnerweg"), true, false)?.second)
        // a complete abbreviation: as written or the street word, as whole words
        assertEquals(listOf(listOf(" bremer str ", " bremer strasse ")), splitStreetWords(QueryWords.of("Bremerstr Bremen"), true, true)?.second)
        assertEquals(null, splitStreetWords(QueryWords.of("Berlinerpl 7"), true, true))
        // no more than MAX_QUERY_WORDS words
        assertEquals(MAX_QUERY_WORDS, splitStreetWords(QueryWords.spaced(List(MAX_QUERY_WORDS - 1) { "rastatterstrasse" }), true, false)?.first?.words?.size)
        assertEquals(null, splitStreetWords(QueryWords.spaced(List(MAX_QUERY_WORDS) { "rastatterstrasse" }), true, false))
        assertEquals("rastatter str", split("rastatterstr"))
        assertEquals("berliner plat", split("Berlinerplat"))
        for (none in listOf("Berlinerpla", "rastatterstr ", "Daimlerstr 6", "Amsterdam", "Hauptstraße", "Rastatterst", "Merweg", "Rastatter Straße", "Wasserburg")) {
            assertEquals(none, null, split(none))
        }
    }

    @Test
    fun `finds a name typed wrong, also in its first letter`() {
        for (typo in listOf("Stiftskriche", "Ztiftskirche", "Stifskirche")) {
            val found = ask("/api", "q" to typo, marktplatz, marktplatzLat)
            assertTrue("$typo: ${found.map { it.s("name") }}", found.take(3).any { it.s("name") == "Stiftskirche St. Georg" })
        }
    }

    @Test
    fun `a short word typed wrong, two letters swapped or the first one wrong`() {
        // a short word has too few three-letter chunks to find it by ("rwee" shares none with "rewe")
        for (typo in listOf("rwee", "Rewe", "erwe", "Aldo", "Lldi")) {
            val found = ask("/api", "q" to typo, marktplatz, marktplatzLat)
            val want = if (typo.lowercase().startsWith("r") || typo.lowercase().startsWith("e")) "rewe" else "aldi"
            assertTrue("$typo: ${found.map { it.s("name") }}", found.take(5).any { it.s("name")?.lowercase()?.contains(want) == true })
        }
        // … also while it is being typed: "rwe" starts within one edit of "rewe"
        val typing = ask("/api", "q" to "Rwe", marktplatz, marktplatzLat)
        assertTrue(typing.map { it.s("name") }.toString(), typing.any { it.s("name")?.lowercase()?.contains("rewe") == true })
    }

    @Test
    fun `finds an address with a typo in the street or the town`() {
        // e2e_tests.rs `address_with_a_typo`: the house number is no word of the street, so a typo
        // in the street or the town used to end without the house
        for (q in listOf(
            "Münzgsase 32 Tübingen",
            "Münzgasse 32 Tübignen",
            "32 Münzgasse Tübignen",
            "Munzgsase 32, Tübingen",
            // a word that no address has: the others are enough
            "Münzgsase 32 Tübingen Hinterhof",
        )) {
            val hit = ask("/api", "q" to q).first()
            assertEquals(q, listOf("Münzgasse", "32"), listOf(hit.s("street"), hit.s("housenumber")))
        }
        // a number that the street doesn't have: no other house instead
        assertEquals(emptyList<Any>(), houses("Münzgsase 999 Tübingen"))
        // the town is only in the addresses: no place in the region has its name
        val local = open(File("src/test/resources/fixtures/offline/hn-city.search.sqlite"))
        assertTrue(local.index.nameWord("rollingen").isEmpty())
        val rollingen = OfflineGeocoder { listOf(local) }
        for (q in listOf("Rue de Luxembourg 187, Rollignen", "Rue de Luxembuorg 187, Rollingen")) {
            val first = Json.parseToJsonElement(rollingen.answer("/api", listOf("q" to q)).body).jsonObject["features"]!!.jsonArray.first()
            assertEquals(q, "2001", first.jsonObject["properties"]!!.jsonObject.s("osm_id"))
        }
    }

    /** The house numbers of streets found, not the places found by a name of their own (an answer shows both alike). */
    private fun houses(q: String) = region.search(SearchParams(q = q)).filter { it.target.isHn }.map {
        region.index.info(it.target.doc)!!.names["default"]!! to region.index.housenumbers(it.target.doc)[it.target.hn].text
    }

    @Test
    fun `finds an address when only houses are asked for`() {
        // e2e_tests.rs `only_houses_asked_for`: the houses hang on their street, which the layer leaves out
        for ((q, number) in listOf(
            "Münzgasse 32 Tübingen" to "32",
            "Marktgasse 6 Tübingen" to "4-6",
            // with a typo
            "Münzgsase 32 Tübingen" to "32",
        )) {
            for (layers in listOf(emptyList(), listOf("house"), listOf("house", "street"))) {
                val hit = ask("/api", "q" to q, *layers.map { "layer" to it }.toTypedArray()).first()
                assertEquals("$q $layers", number, hit.s("housenumber"))
            }
            val houses = ask("/api", "q" to q, "layer" to "house")
            assertTrue("$q: $houses", houses.all { it.s("housenumber") != null })
            val streets = ask("/api", "q" to q, "layer" to "street")
            assertTrue("$q: $streets", streets.all { it.s("housenumber") == null })
        }
        // more streets of the name in the villages of the district than the first questions let in:
        // the town's own is looked up by its place
        val local = OfflineGeocoder { listOf(open(File("src/test/resources/fixtures/offline/only-houses.search.sqlite"))) }
        fun ids(q: String, layers: List<String>) =
            Json.parseToJsonElement(local.answer("/api", listOf("q" to q) + layers.map { "layer" to it }).body).jsonObject["features"]!!
                .jsonArray.map { it.jsonObject["properties"]!!.jsonObject.s("osm_id") }
        for (layers in listOf(emptyList(), listOf("house"), listOf("house", "street"))) {
            assertEquals("$layers", "5001", ids("Lindenweg 5 Tübingen", layers).first())
        }
        // a street with the number in its name isn't shown, so it doesn't end the search for what is on it
        assertEquals(listOf("5012"), ids("Landstraße 1 Tübingen", listOf("house")))
    }

    @Test
    fun `what the search for the houses of misspelled streets leaves alone`() {
        // e2e_tests.rs `address_with_a_typo_or_not`
        // no typo: the street lacks the number, and a similar one that has it is another address
        assertEquals("Hirschgasse" to "12", houses("Hirschgasse 12 Tübingen").first())
        assertEquals(emptyList<Any>(), houses("Kirchgasse 12 Tübingen"))
        // a short word is needed as typed
        assertEquals(emptyList<Any>(), houses("Zx Münzgsase 32 Tübingen"))
        // a word of the street's name is needed, not only its town …
        assertEquals(emptyList<Any>(), houses("B 5 Tübignen"))
        assertEquals(emptyList<Any>(), houses("Biererstraße 5, 72070 Tübingen Altstadt"))
        // … a short one as a whole
        val am = houses("Am 5 Tübignen")
        assertTrue(am.toString(), am.isNotEmpty() && am.all { (street, number) -> street.startsWith("Am ") && number == "5" })
        // a street that isn't there is no other street with a common word of its name
        for (q in listOf("Am Kleinen Quoxelbrink 5 Tübignen", "5 Am Kleinen Quoxelbrink Tübignen", "Hechinger Straße 2, 72070 Tübingen Altstadt")) {
            assertEquals(q, emptyList<Any>(), houses(q))
        }
        assertEquals("Am Kleinen Ämmerle" to "5", houses("Am Kleinen Ämmrele 5 Hinterhof Tübingen").first())
        // a number may be part of a name: the house doesn't end the search
        assertEquals("Uhlandstraße" to "8", houses("Uhlandstrase 8 Tübingen").first())
        val names = ask("/api", "q" to "Uhlandstrase 8 Tübingen").map { it.s("name") }
        assertTrue(names.toString(), "Uhlandstraße 8" in names)
        // the fewer letters to correct, the better
        assertEquals(listOf("Kirchgasse" to "13", "Hirschgasse" to "13"), houses("Virchgasse 13 Tübingen"))
        assertEquals(listOf("Hirschgasse" to "13", "Kirchgasse" to "13"), houses("Girschgasse 13 Tübingen"))
    }

    @Test
    fun `a street one region has as typed ends the search for similar streets in the others`() {
        // a region that doesn't know Kirchgasse, which has no 12, but Hirschgasse, which has one
        val copy = File.createTempFile("without", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(copy, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(copy.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("DELETE FROM nw WHERE w = 'kirchgasse'")
        }
        val other = open(copy)
        fun streets(vararg regions: OfflineSearch): List<String?> {
            val answer = OfflineGeocoder { regions.toList() }.answer("/api", listOf("q" to "Kirchgasse 12 Tübingen"))
            return Json.parseToJsonElement(answer.body).jsonObject["features"]!!.jsonArray.map { it.jsonObject["properties"]!!.jsonObject }
                .filter { it.s("housenumber") == "12" }.map { it.s("street") }
        }
        assertTrue("Hirschgasse" in streets(other))
        assertEquals(emptyList<String?>(), streets(region, other))
        assertEquals(emptyList<String?>(), streets(other, region))
    }

    @Test
    fun `the strings one edit away`() {
        val near = oneEditAway("ab") { "abc".codePoints().toArray() }
        // itself, left out, swapped, changed, put in
        for (w in listOf("ab", "a", "b", "ba", "bb", "cb", "aa", "ac", "aab", "cab", "abb", "abc", "acb")) assertTrue(w, w in near)
        assertFalse("abcd" in near)
        val d = Distance()
        val a = "ab".codePoints().toArray()
        assertTrue(near.all { d.load(it); d.within(a, 1, false) })
    }

    @Test
    fun `the address of a point, and the places of a kind around it`() {
        // a pin at the church's door
        val here = ask("/reverse", "lon" to "9.0560", "lat" to "48.5201").first()
        assertNotNull(here.s("street") ?: here.s("name"))
        // pharmacies around the market place: all of them pharmacies, the nearest first
        val pharmacies = ask("/reverse", marktplatz, marktplatzLat, "osm_tag" to "amenity:pharmacy", "radius" to "1", "limit" to "10")
        assertTrue(pharmacies.size >= 3)
        assertTrue(pharmacies.all { it.s("osm_key") == "amenity" && it.s("osm_value") == "pharmacy" })
        assertEquals("Dr. Linz'sche Apotheke am Marktbrunnen", pharmacies.first().s("name"))
        // a place the index has under two of the kinds asked for (a café that is a pastry shop):
        // once for each, as the server answers (the nearby list then counts it for both chips)
        val cafes = ask("/reverse", "lon" to "9.0576", "lat" to "48.5196", "osm_tag" to "amenity:cafe", "osm_tag" to "shop:pastry", "radius" to "1", "limit" to "50")
        val roecker = cafes.filter { it.s("osm_id") == "4347447721" }.map { "${it.s("osm_key")}=${it.s("osm_value")}" }
        assertEquals(setOf("amenity=cafe", "shop=pastry"), roecker.toSet())
        assertEquals(2, roecker.size)
        // … and once where only one of them is asked for
        val onlyCafes = ask("/reverse", "lon" to "9.0576", "lat" to "48.5196", "osm_tag" to "amenity:cafe", "radius" to "1", "limit" to "50")
        assertEquals(1, onlyCafes.count { it.s("osm_id") == "4347447721" })
    }

    @Test
    fun `nearby can ask the offline index for the next fifty places`() {
        fun nearby(limit: Int) = ask("/reverse", marktplatz, marktplatzLat, "osm_tag" to "amenity", "radius" to "2", "limit" to limit.toString())
        val more = nearby(101)
        assertEquals(100, more.size)
        assertEquals(nearby(50), more.take(50))
        assertEquals(50, ask("/reverse", marktplatz, marktplatzLat, "radius" to "2", "limit" to "101").size)
    }

    @Test
    fun `places of a kind with an extra tag (osm_extra, as the server)`() {
        val near = arrayOf(marktplatz, marktplatzLat, "osm_tag" to "amenity:restaurant", "radius" to "1", "limit" to "50")
        fun JsonObject.cuisines() = this["extra"]?.jsonObject?.get("cuisine")?.jsonPrimitive?.content
            ?.split(';')?.map { it.trim().lowercase() }.orEmpty()
        val all = ask("/reverse", *near)
        // the old town's most common cuisine, whatever it is in this cut of the data
        val cuisine = all.flatMap { it.cuisines() }.groupingBy { it }.eachCount().maxBy { it.value }.key
        val some = ask("/reverse", *near, "osm_extra" to "cuisine:$cuisine")
        assertTrue(some.isNotEmpty() && some.size < all.size)
        assertTrue(some.all { cuisine in it.cuisines() })
        assertTrue(some.map { it.s("osm_id") }.containsAll(all.filter { cuisine in it.cuisines() }.map { it.s("osm_id") }))
        // an alternative of another tag: those too; a value no place has: none
        val either = ask("/reverse", *near, "osm_extra" to "cuisine:$cuisine|wheelchair:yes")
        assertTrue(either.size >= some.size)
        assertTrue(ask("/reverse", *near, "osm_extra" to "cuisine:no_such_cuisine").isEmpty())
    }

    @Test
    fun `refuses what the server refuses`() {
        assertEquals(400, geocoder.answer("/reverse", listOf("lon" to "9", "lat" to "48", "osm_extra" to "cuisine")).status)
        assertEquals(400, geocoder.answer("/api", emptyList()).status)
        assertEquals(400, geocoder.answer("/api", listOf("q" to "x", "osm_tag" to "a:b:c")).status)
        assertEquals(400, geocoder.answer("/api", listOf("q" to "x", "layer" to "planet")).status)
        assertEquals(400, geocoder.answer("/reverse", listOf("lon" to "9")).status)
        assertEquals(404, geocoder.answer("/lookup", emptyList()).status)
    }

    @Test
    fun `two regions over the same place give it once`() {
        val copy = File.createTempFile("second", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(copy, overwrite = true)
        val two = OfflineGeocoder { listOf(region, open(copy)) }
        val body = two.answer("/api", listOf("q" to "Apotheke", "limit" to "20")).body
        val ids = Json.parseToJsonElement(body).jsonObject["features"]!!.jsonArray.map {
            it.jsonObject["properties"]!!.jsonObject.s("osm_id")
        }
        assertTrue(ids.size >= 5)
        assertEquals(ids, ids.distinct())
        // an address too: a house number is its own OSM object in both
        val houses = two.answer("/api", listOf("q" to "Münzgasse 32", "limit" to "20")).body
        val keys = Json.parseToJsonElement(houses).jsonObject["features"]!!.jsonArray.map {
            val p = it.jsonObject["properties"]!!.jsonObject
            listOf(p.s("osm_type"), p.s("osm_id"), p.s("housenumber"))
        }
        assertEquals(1, keys.count { it[2] == "32" })
        assertEquals(keys, keys.distinct())
    }

    @Test
    fun `numbers of streets without an OSM object are told apart`() {
        // "Oberer Wert" is such a street (numbers whose street has no name of its own in OSM)
        val hit = region.search(SearchParams(q = "Oberer Wert 8")).first { it.target.isHn }
        val number = region.index.housenumbers(hit.target.doc)[hit.target.hn]
        assertEquals("", region.index.info(hit.target.doc)?.osm.orEmpty())
        assertEquals("8", number.text)
        // by its own OSM object and number, not by "#8" (which every such street's 8 would share)
        assertEquals("${number.osm}#8", geocoder.identity(region, hit))
        assertTrue(number.osm.orEmpty().isNotEmpty())
    }

    @Test
    fun `of the numbers typed, each one the street has is a candidate`() {
        // a street with a house "72070" too: the postcode typed is no house number of it
        // (search.rs takes each number the street has, not the first one)
        val street = region.search(SearchParams(q = "Münzgasse 32")).first { it.target.isHn }.target.doc
        val copy = open(numbersCopy(street, "32" to 0, "32a" to 0, "72070" to 0))
        fun numbers(q: String) = copy.search(SearchParams(q = q)).filter { it.target.isHn && it.target.doc == street }
            .map { copy.index.housenumbers(street)[it.target.hn].text }
        assertEquals(listOf("32", "72070"), numbers("72070 Tübingen, Münzgasse 32"))
        // … but of one number, its first reading the street has: "32 a" is 32a, not 32 too
        assertEquals(listOf("32a"), numbers("Münzgasse 32 a"))
    }

    @Test
    fun `a multibyte number leaves the next number and its negative OSM delta intact`() {
        val street = region.search(SearchParams(q = "Münzgasse 32")).first { it.target.isHn }.target.doc
        // N100 and W8 are stored as 401 and 34. The second object's id goes backwards.
        val copy = open(numbersCopy(street, "12½" to 8, "14" to 8, osmDelta = { if (it == 0) 401 else -367 }))
        val numbers = copy.index.housenumbers(street)
        assertEquals(listOf("12½" to "N100", "14" to "W8"), numbers.map { it.text to it.osm })
    }

    @Test
    fun `the numbers of one OSM object tagged with two stay two`() {
        // an object tagged "addr:housenumber=11;13" is two numbers with one OSM object (the
        // second's OSM delta 0)
        val street = region.search(SearchParams(q = "Münzgasse 32")).first { it.target.isHn }.target.doc
        val copy = open(numbersCopy(street, "11" to 8, "13" to 8, osmDelta = { if (it == 0) 21 else 0 }))
        val numbers = copy.index.housenumbers(street)
        assertEquals(listOf("11", "13"), numbers.map { it.text })
        assertEquals(numbers[0].osm, numbers[1].osm)
        val keys = numbers.indices.map { i -> geocoder.identity(copy, Hit(Target(street, i), 1.0, 9.0, 48.0)) }
        assertEquals(2, keys.distinct().size)
    }

    @Test
    fun `two swaps of neighbours are two edits, found through the chunks they leave`() {
        // "stiftskirche": t↔i and r↔c, which change eight of its twelve chunks
        val typed = SearchParams(q = "Sitftskicrhe")
        val pending = region.begin(typed)
        assertFalse(pending.strong)
        // without the typo retry nothing (as when another region found it as typed) …
        assertTrue(region.begin(typed).finish(typo = false, foundStreet = false, calledNear = false).none { region.index.info(it.target.doc)?.names?.values?.any { n -> n.contains("Stiftskirche") } == true })
        // … with it the church
        val found = ask("/api", "q" to "Sitftskicrhe", marktplatz, marktplatzLat)
        assertEquals("Stiftskirche St. Georg", found.first().s("name"))
        assertTrue(region.begin(SearchParams(q = "Stiftskirche")).strong)
    }

    @Test
    fun `the point of a street whose own is outside the region is no reverse answer, its numbers are`() {
        // Bismarckstraße: its own point east of the region, its numbers 10… inside; by number 10
        val here = ask("/reverse", "lon" to "9.062461", "lat" to "48.517328", "limit" to "1").single()
        assertEquals("Bismarckstraße", here.s("street"))
        assertTrue(here.toString(), here.s("housenumber") != null)
    }

    @Test
    fun `a street crossing the region's edge has only its numbers inside`() {
        val (w, s, e, n) = listOf(9.045, 48.515, 9.065, 48.525)
        var numbers = 0
        for (doc in 0 until region.index.docs) {
            for (h in region.index.housenumbers(doc)) {
                numbers++
                assertTrue("${h.text} at ${h.lon},${h.lat}", h.lon in w - 1e-6..e + 1e-6 && h.lat in s - 1e-6..n + 1e-6)
            }
        }
        assertTrue(numbers > 1000)
    }

    @Test
    fun `both fresh and cached tiles match the document coordinates`() {
        val index = region.index
        for (ids in listOf(0 until index.docs, index.docs - 1 downTo 0)) {
            for (i in ids) {
                val (x, y) = tile(index.lon(i), index.lat(i), REV_ZOOM)
                assertEquals((x shl 16) or y, index.tile16(i))
            }
        }
    }

    @Test
    fun `a table missing is damage, though SQLite finds nothing wrong`() {
        for (sql in listOf("DROP TABLE nw", "ALTER TABLE rev DROP COLUMN s", "DROP TABLE meta", "ALTER TABLE nw DROP COLUMN n")) {
            val copy = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
            fixture.copyTo(copy, overwrite = true)
            android.database.sqlite.SQLiteDatabase.openDatabase(copy.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use { it.execSQL(sql) }
            try {
                open(copy)
                fail("opened after $sql")
            } catch (_: DamagedIndexException) {
            }
        }
    }

    @Test
    fun `a posting list of another kind, or with an id beyond the documents, is damage`() {
        // (the last two: 2^32, which an int cut would read as 0, and 2^64, which 64 bits would)
        for (p in listOf("x'02'", "x'00ffffff7f'", "x'008080808010'", "x'0080808080808080808002'")) {
            val copy = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
            fixture.copyTo(copy, overwrite = true)
            android.database.sqlite.SQLiteDatabase.openDatabase(copy.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
                it.execSQL("UPDATE nw SET p = $p")
            }
            try {
                open(copy).search(SearchParams(q = "Stiftskirche"))
                fail("searched postings $p")
            } catch (_: DamagedIndexException) {
            }
        }
    }

    @Test
    fun `a house number carries its own OSM object`() {
        val hit = ask("/api", "q" to "Münzgasse 32", marktplatz, marktplatzLat).first()
        assertEquals("32", hit.s("housenumber"))
        assertTrue(hit.toString(), hit.s("osm_type") in setOf("N", "W"))
        assertTrue(hit.toString(), (hit.s("osm_id")?.toLongOrNull() ?: 0) > 0)
    }

    @Test
    fun `house number flags - a named place's number is marked, an unknown flag is damage`() {
        val street = region.search(SearchParams(q = "Münzgasse 32")).first { it.target.isHn }.target.doc
        fun withNumbers(vararg rows: Pair<String, Int>): File = numbersCopy(street, *rows)
        val numbers = open(withNumbers("1" to 16, "2" to 0)).index.housenumbers(street)
        assertEquals(listOf("1" to true, "2" to false), numbers.map { it.text to it.named })
        try {
            open(withNumbers("1" to 32)).index.housenumbers(street)
            fail("read a house number flag this app doesn't know")
        } catch (_: DamagedIndexException) {
        }
    }

    /**
     * A copy of the fixture whose `street` has these numbers (text, flags), as offline.rs
     * encode_hns writes them (at the street's point; with HN_OSM the OSM delta `osmDelta`).
     */
    private fun numbersCopy(street: Int, vararg rows: Pair<String, Int>, osmDelta: (Int) -> Int = { 0 }): File {
        // the street's block, its numbers as offline.rs encode_hns writes them (at the street's point)
        val raw = java.io.ByteArrayOutputStream()
        fun varint(v: Int) {
            var x = v
            while (x >= 0x80) {
                raw.write((x and 0x7f) or 0x80)
                x = x ushr 7
            }
            raw.write(x)
        }
        varint(1)
        varint(street % 64)
        varint(rows.size)
        for ((i, row) in rows.withIndex()) {
            val (text, flags) = row
            val bytes = text.toByteArray()
            varint(bytes.size)
            raw.write(bytes)
            varint(0)
            varint(0)
            raw.write(flags)
            if (flags and 8 != 0) {
                val delta = osmDelta(i)
                varint((delta shl 1) xor (delta shr 31))
            }
        }
        val z = java.io.ByteArrayOutputStream().also { out ->
            java.util.zip.DeflaterOutputStream(out).use { it.write(raw.toByteArray()) }
        }.toByteArray()
        val copy = File.createTempFile("flags", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(copy, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(copy.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use { db ->
            db.execSQL("UPDATE hn SET z = ? WHERE b = ?", arrayOf<Any>(z, street / 64))
            // the street's document says how many it has now
            val block = db.rawQuery("SELECT z FROM doc WHERE b = ?", arrayOf((street / 64).toString())).use { c -> c.moveToFirst(); c.getBlob(0) }
            val lines = java.util.zip.InflaterInputStream(block.inputStream()).readBytes().decodeToString().split('\n').toMutableList()
            lines[street % 64] = lines[street % 64].replace(Regex("\"h\":\\d+"), "\"h\":${rows.size}")
            val doc = java.io.ByteArrayOutputStream().also { out ->
                java.util.zip.DeflaterOutputStream(out).use { it.write(lines.joinToString("\n").toByteArray()) }
            }.toByteArray()
            db.execSQL("UPDATE doc SET z = ? WHERE b = ?", arrayOf<Any>(doc, street / 64))
        }
        return copy
    }

    @Test
    fun `regions' hits merge by their best score, shown as the place itself where a region has it`() {
        fun c(doc: Int, score: Double, key: String, named: Boolean = false) = Cand(region, Hit(Target(doc, if (named) 0 else -1), score, 9.0, 48.0), key, named)
        // the shop: a number standing for it scores 5 in one region, the shop itself 3 in another
        val merged = mergeRegions(listOf(c(1, 5.0, "N7", named = true), c(2, 3.0, "N7"), c(3, 4.0, "W9"), c(4, 1.0, "N8")), 2)
        assertEquals(listOf(2, 3), merged.map { it.hit.target.doc })
        // only numbers standing for it: the best of them
        assertEquals(listOf(5), mergeRegions(listOf(c(5, 2.0, "N7", named = true), c(6, 1.0, "N7", named = true)), 5).map { it.hit.target.doc })
    }

    @Test
    fun `no format and a broken posting list are damage`() {
        fun damagedBy(sql: String): File = File.createTempFile("broken", ".search.sqlite").apply {
            deleteOnExit()
            fixture.copyTo(this, overwrite = true)
            android.database.sqlite.SQLiteDatabase.openDatabase(path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use { it.execSQL(sql) }
        }
        try {
            open(damagedBy("DELETE FROM meta WHERE k = 'format'"))
            fail("opened a file without a format")
        } catch (_: DamagedIndexException) {
        }
        // a raw posting list whose varint runs past its end
        val broken = open(damagedBy("UPDATE nw SET p = x'0080'"))
        try {
            broken.search(SearchParams(q = "Stiftskirche"))
            fail("searched a broken posting list")
        } catch (_: DamagedIndexException) {
        }
    }

    @Test
    fun `a cut-off block and a bad required value are damage`() {
        val whole = java.io.ByteArrayOutputStream().also { out ->
            java.util.zip.DeflaterOutputStream(out).use { it.write(ByteArray(10_000) { (it % 7).toByte() }) }
        }.toByteArray()
        assertEquals(10_000, inflate(whole).size)
        try {
            inflate(whole.copyOf(whole.size / 2))
            fail("read a cut-off block")
        } catch (_: java.util.zip.DataFormatException) {
        }
        val copy = File.createTempFile("meta", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(copy, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(copy.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE meta SET v = 'x' WHERE k = 'doc_block'")
        }
        try {
            open(copy)
            fail("opened a file without a block size")
        } catch (_: DamagedIndexException) {
        }
    }

    @Test
    fun `a region whose index fails is left out, the others answer`() {
        val damaged = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(damaged, overwrite = true)
        // the records are fine (it opens), the documents don't inflate
        android.database.sqlite.SQLiteDatabase.openDatabase(damaged.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE doc SET z = x'0001020304'")
        }
        val bad = open(damaged)
        val failed = ArrayList<Throwable>()
        val engines = object : SearchEngines {
            override fun <T> use(block: (List<OfflineSearch>) -> T): T = block(listOf(bad, region))
            override fun failed(engine: OfflineSearch, e: Throwable) {
                assertTrue(engine === bad)
                failed += e
            }
        }
        val answer = OfflineGeocoder(engines).answer("/api", listOf("q" to "Stiftskirche"))
        assertEquals(200, answer.status)
        assertTrue(answer.body, answer.body.contains("Stiftskirche St. Georg"))
        assertTrue(failed.isNotEmpty())
        // only the damaged one: no answer at all
        val alone = object : SearchEngines {
            override fun <T> use(block: (List<OfflineSearch>) -> T): T = block(listOf(bad))
        }
        assertEquals(503, OfflineGeocoder(alone).answer("/api", listOf("q" to "Stiftskirche")).status)
        // … also when it fails only while its winners are written: a reverse lookup of a kind
        // finds its hits in the records and their identity in the documents, and reads the
        // address parts only for the answer
        val noParts = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noParts, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noParts.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE part SET j = 'x'")
        }
        val partless = open(noParts)
        val pharmacies = listOf("lon" to "9.0536", "lat" to "48.5203", "osm_tag" to "amenity:pharmacy", "radius" to "1", "limit" to "5")
        val near = OfflineGeocoder { listOf(partless) }.answer("/reverse", pharmacies)
        assertEquals(near.body, 503, near.status)
        val nearToo = OfflineGeocoder { listOf(partless, region) }.answer("/reverse", pharmacies)
        assertEquals(200, nearToo.status)
        assertTrue(nearToo.body, nearToo.body.contains("pharmacy"))
        // a document block gone is damage too, not "no such place"
        val noDocs = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noDocs, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noDocs.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("DELETE FROM doc")
        }
        try {
            open(noDocs).index.info(0)
            fail("read a document of a block that is gone")
        } catch (_: DamagedIndexException) {
        }
        // … and a block missing a line (the others would be read as their neighbours)
        val shifted = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(shifted, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(shifted.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use { db ->
            val z = db.rawQuery("SELECT z FROM doc WHERE b = 0", null).use { c -> c.moveToFirst(); c.getBlob(0) }
            val text = java.util.zip.InflaterInputStream(z.inputStream()).readBytes().decodeToString()
            val cut = java.io.ByteArrayOutputStream().also { out ->
                java.util.zip.DeflaterOutputStream(out).use { it.write(text.substringAfter('\n').toByteArray()) }
            }.toByteArray()
            db.execSQL("UPDATE doc SET z = ? WHERE b = 0", arrayOf<Any>(cut))
        }
        try {
            open(shifted).index.info(0)
            fail("read a block with a document missing")
        } catch (_: DamagedIndexException) {
        }
        // … and a street's house numbers gone (the street says how many it has)
        val street = region.search(SearchParams(q = "Münzgasse 32")).first { it.target.isHn }.target.doc
        val noNumbers = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noNumbers, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noNumbers.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("DELETE FROM hn WHERE b = ?", arrayOf<Any>(street / 64))
        }
        try {
            open(noNumbers).index.housenumbers(street)
            fail("read a street without the house numbers it has")
        } catch (_: DamagedIndexException) {
        }
        // a region failing while its words are looked up (a broken posting list): the other answers
        val noWords = File.createTempFile("damaged", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(noWords, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(noWords.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE nw SET p = x'0080'")
        }
        val broken = open(noWords)
        val failedToo = ArrayList<OfflineSearch>()
        val both = object : SearchEngines {
            override fun <T> use(block: (List<OfflineSearch>) -> T): T = block(listOf(broken, region))
            override fun failed(engine: OfflineSearch, e: Throwable) {
                failedToo += engine
            }
        }
        val found = OfflineGeocoder(both).answer("/api", listOf("q" to "Stiftskirche"))
        assertEquals(200, found.status)
        assertTrue(found.body, found.body.contains("Stiftskirche St. Georg"))
        assertEquals(listOf(broken), failedToo)
    }

    @Test
    fun `a place's Wikipedia text`() {
        val doc = region.findOsm("W29274390", 9.0560, 48.5201)
        assertNotNull(doc)
        val texts = region.index.wiki(doc!!)
        val de = texts["de"]
        assertNotNull(de)
        assertTrue(de!!.text, de.text.contains("Tübingen"))
        assertTrue(de.text.length <= 400)
        assertEquals("Stiftskirche (Tübingen)", de.title)
        // another place, far away, is not this one
        assertEquals(null, region.findOsm("W29274390", 13.4, 52.5))
    }

    @Test
    fun `a card preview reads one reverse cell without loading the region's records`() {
        OfflineSearchDb(fixture).use { db ->
            val queries = mutableListOf<String>()
            val counted = object : IndexDb {
                override fun <T> query(sql: String, args: Array<String>, row: (IndexRow) -> T): List<T> {
                    queries += sql
                    return db.query(sql, args, row)
                }
            }
            val texts = counted.wikiInCell(9.056, 48.5201) { it.o == "W29274390" }
            assertEquals("Stiftskirche (Tübingen)", texts["de"]?.title)
            assertEquals(1, queries.count { "FROM rev " in it })
            assertEquals(1, queries.count { "FROM doc " in it })
            assertFalse(queries.any { "FROM rec" in it })
        }
    }

    @Test
    fun `the offline place card's text, for a place as the app knows it`() {
        val region = org.openwebmap.app.core.offline.OfflineRegion(
            "tuebingen-mitte", "Tübingen", listOf(9.045, 48.515, 9.065, 48.525), 1, 1, "20261202T095029Zee59f09b",
            searchBytes = fixture.length(), searchFormat = SEARCH_INDEX_FORMAT,
        )
        val regions = org.openwebmap.app.data.OfflineSearchRegions({ listOf(region) }, { fixture })
        val church = org.openwebmap.app.core.model.Place(
            id = "W29274390", name = "Stiftskirche St. Georg", lngLat = org.openwebmap.app.core.geo.LngLat(9.0560, 48.5201),
            osmType = "way", osmId = 29274390,
        )
        val de = regions.description(church, "de")
        assertNotNull(de)
        assertEquals("https://de.wikipedia.org/wiki/Stiftskirche_%28T%C3%BCbingen%29", de!!.url)
        assertEquals("CC BY-SA 4.0", de.license)
        assertEquals("de", de.lang)
        // a language without a text: English, else the country's, which the card names
        val nl = regions.description(church, "nl")!!
        assertTrue(nl.url.startsWith("https://${nl.lang}.wikipedia.org/"))
        assertEquals(null, regions.description(church.copy(osmId = 1), "de"))
    }

    @Test
    fun `a file of another format is not read`() {
        val newer = File.createTempFile("newer", ".search.sqlite").apply { deleteOnExit() }
        fixture.copyTo(newer, overwrite = true)
        android.database.sqlite.SQLiteDatabase.openDatabase(newer.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE meta SET v = '${SEARCH_INDEX_FORMAT + 1}' WHERE k = 'format'")
        }
        try {
            open(newer)
            fail("read a file of format ${SEARCH_INDEX_FORMAT + 1}")
        } catch (e: UnsupportedIndexException) {
            assertEquals(SEARCH_INDEX_FORMAT + 1, e.format)
        }
    }

    @Test
    fun `a typo is corrected by one name of a place, not by the closest words of all of them`() {
        // "brandenburgr" is one edit from "brandenburg" (English name) and from "brandenburger"
        // (local name); the words of all names together correct it to "brandenburg tor"
        val vw = View(name = "brandenburg gate", secondary = mutableListOf("brandenburger tor"))
        val words = listOf("brandenburgr", "tor")
        val rr = region.typoRerank(words, listOf("brandenburg", "tor"), false, listOf("Brandenburger Tor", "Brandenburg Gate"), emptySet(), vw)
        assertEquals(0.95, rr, 1e-9)
        assertTrue(rerank(RerankQuery("brandenburg tor"), vw) < 0.5)
    }

    @Test
    fun `the local name is as exact as the name in the request language`() {
        val v = View(name = "museum island", secondary = mutableListOf("museumsinsel"), local = "museumsinsel")
        assertEquals(0.999, rerank(RerankQuery("Museumsinsel"), v), 1e-9)
        assertEquals(0.999, rerank(RerankQuery("Hofbräuhaus"), View(name = "hofbrauhaus am platzl", local = "hofbrauhaus")), 1e-9)
        val alt = View(name = "museum island", secondary = mutableListOf("museumsinsel"))
        assertEquals(0.95, rerank(RerankQuery("Museumsinsel"), alt), 1e-9)
    }

    @Test
    fun `the typo distance is editDistance`() {
        val rnd = Random(7)
        val alphabet = "abcdeäöüß"
        fun word() = (0 until rnd.nextInt(0, 9)).map { alphabet[rnd.nextInt(alphabet.length)] }.joinToString("")
        val d = Distance()
        repeat(3000) {
            val a = word()
            val b = word()
            d.load(b)
            val cps = a.codePoints().toArray()
            for (max in 0..2) {
                for (prefix in listOf(false, true)) {
                    assertEquals("$a $b $max $prefix", editDistance(a, b, max, prefix) != null, d.within(cps, max, prefix))
                }
            }
        }
    }

    @Test
    fun `merging and intersecting posting lists`() {
        val rnd = Random(11)
        fun list(n: Int, range: Int) = (0 until n).map { rnd.nextInt(range) }.distinct().sorted().toIntArray()
        repeat(300) {
            val lists = (0 until rnd.nextInt(1, 6)).map { list(rnd.nextInt(0, if (rnd.nextBoolean()) 20 else 2000), 5000) }
            val sets = lists.map { it.toSet() }
            assertEquals(sets.flatten().toSortedSet().toList(), unionAll(lists).toList())
            // one list much shorter than the other: looked up instead of walked
            assertEquals(sets[0].intersect(sets.last()).sorted(), intersect(lists[0], lists.last()).toList())
            for (required in 1..lists.size) {
                val want = sets.flatten().toSortedSet().filter { id -> sets.count { id in it } >= required }
                assertEquals(want, atLeast(lists, required).toList())
            }
        }
    }
}
