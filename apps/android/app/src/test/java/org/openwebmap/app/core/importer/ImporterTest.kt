package org.openwebmap.app.core.importer

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.place.cardAddress
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.text.mergePlaces
import org.openwebmap.app.core.text.toGPX
import org.openwebmap.app.core.text.toGeoJSON
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** A port of the web app's importer/importer.test.ts, with the same files. */
class ImporterTest {
    private val fixtures = File("../../web/src/importer/fixtures")
    private fun fixture(name: String): ByteArray = File(fixtures, name).readBytes()
    private val expected = Json.parseToJsonElement(File(fixtures, "expected.json").readText()).jsonObject

    private fun read(name: String, bytes: ByteArray, maxFile: Int = MAX_FILE_BYTES, maxTotal: Int = MAX_TOTAL_BYTES) =
        readFiles(listOf(PickedFile(name) { ByteArrayInputStream(bytes) }), maxFile, maxTotal)

    private fun names(result: Imported) = result.items.map { it.name }

    /** A ZIP with these files; `stored`: those not compressed. */
    private fun zip(vararg files: Pair<String, ByteArray>, stored: Set<String> = emptySet()): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            for ((name, bytes) in files) {
                val entry = ZipEntry(name)
                if (name in stored) {
                    entry.method = ZipEntry.STORED
                    entry.size = bytes.size.toLong()
                    entry.crc = CRC32().apply { update(bytes) }.value
                }
                zip.putNextEntry(entry)
                zip.write(bytes)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    @Test
    fun `separate tracks do not count jumps between them or take point names`() {
        val tracks = parseTracks(
            """<gpx>
                <trk><name>A &amp; B</name><trkseg><trkpt lat="48" lon="9"><name>Hill</name></trkpt><trkpt lat="48.01" lon="9"/></trkseg></trk>
                <trk><name>One point</name><trkseg><trkpt lat="48" lon="10"/></trkseg></trk>
                <trk><trkseg><trkpt lat="51" lon="9"/><trkpt lat="51.01" lon="9"/></trkseg></trk>
                <rte><rtept lat="1" lon="2"/><rtept lat="2" lon="3"/></rte>
            </gpx>""",
        )
        assertEquals(listOf("A & B", ""), tracks.map { it.name })
        for (track in tracks) assertEquals(1112.0, track.distanceM, 1.0)
    }

    private fun section(vararg latitudes: Double) = "<trk><trkseg>" +
        latitudes.joinToString("") { """<trkpt lat="$it" lon="9"/>""" } + "</trkseg></trk>"

    @Test
    fun `orders the whole chain, keeping small gaps and using a shared stretch only once`() {
        val first = section(48.0, 48.01)
        val middle = section(48.0106, 48.03, 48.031, 48.032, 48.04)
        val last = section(48.03, 48.031, 48.032, 48.05)
        val track = parseTracks("<gpx>$last$first$middle</gpx>").single()
        assertEquals(listOf(48.0, 48.01, 48.0106, 48.03, 48.031, 48.032, 48.05), track.points.map { it.lat })
        assertEquals(5560.0, track.distanceM, 1.0)
        assertEquals(listOf(4, 2, 5), track.segments.map { it.size })
        assertEquals(48.04, track.segments.last().last().lat, 0.0)
    }

    @Test
    fun `retains separate original segments for the map`() {
        val gpx = "<gpx>" + (section(48.0, 49.0) + section(48.0, 47.0)).replace("</trk><trk>", "") + "</gpx>"
        val track = parseTracks(gpx).single()
        assertEquals(listOf(listOf(48.0, 49.0), listOf(48.0, 47.0)), track.segments.map { line -> line.map { it.lat } })
    }

    @Test
    fun `keeps the original choices for branches, cycles, crossings and overlong chains`() {
        val first = section(48.0, 48.01)
        val second = section(48.01, 48.02)
        for (parts in listOf(
            listOf(first, second, section(48.01, 48.03)),
            listOf(first, section(48.01, 48.0)),
            listOf(first, second, section(49.0, 49.01), section(49.01, 49.0)),
            listOf(section(48.0, 48.02, 48.03), section(48.02, 48.04)),
            listOf(section(48.0, 49.0), section(49.0, 50.0)),
        )) {
            assertEquals(parts.size, parseTracks("<gpx>${parts.joinToString("")}</gpx>").size)
        }
    }

    // ---- files of other apps ----

    /** An item as `expected.json` writes it. */
    private data class Entry(val name: String, val at: List<String>?, val near: Boolean, val extra: Extra)

    private fun rounded(d: Double) = "%.6f".format(Locale.ROOT, d)

    private fun entry(json: JsonElement): Entry {
        val item = json.jsonObject
        val more = item.getValue("more").jsonObject
        fun text(key: String) = more[key]?.jsonPrimitive?.content
        val osm = text("osm")
        return Entry(
            item.getValue("name").jsonPrimitive.content,
            item["at"]?.jsonArray?.map { rounded(it.jsonPrimitive.double) },
            item["near"]?.jsonPrimitive?.boolean ?: false,
            Extra(
                address = text("address"), category = text("category"),
                osmType = osm?.let { mapOf('n' to "node", 'w' to "way", 'r' to "relation").getValue(it[0]) }, osmId = osm?.drop(1)?.toLong(),
                note = text("note"),
                lists = listOfNotNull(text("list")) + (more["moreLists"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content },
                label = text("label")?.let { PlaceLabel.valueOf(it.uppercase()) }, ownLabel = text("ownLabel"),
            ),
        )
    }

    @Test
    fun `reads the files of other apps like the web app`() {
        for ((name, items) in expected) {
            val result = read(name, fixture(name))
            assertEquals(
                name,
                items.jsonArray.map(::entry),
                result.items.map { Entry(it.name, it.lngLat?.let { at -> listOf(rounded(at.lon), rounded(at.lat)) }, it.approximate, it.extra) },
            )
            assertEquals(name, name in listOf("my-maps.kml", "my-maps.csv", "organic-maps.gpx"), result.shapes)
        }
    }

    @Test
    fun `reads no more places than could be meant, and says so`() {
        val result = read("x.csv", ("name,lat,lon\n" + "A,50,6\n".repeat(MAX_ITEMS + 1)).toByteArray())
        assertEquals(MAX_ITEMS to true, result.items.size to result.tooBig)
    }

    @Test
    fun `knows a file by its content, not by its name`() {
        assertEquals(2, readText(fixture("osmand.gpx").decodeToString(), "download").items.size)
        assertEquals(3, readText(fixture("my-maps.kml").decodeToString(), "x.gpx").items.size)
    }

    @Test
    fun `finds nothing in what is no file of places, or broken`() {
        for (text in listOf("", "not a file", "{broken", "{\"type\":\"FeatureCollection\"", "[]", "null")) {
            assertEquals(text, emptyList<ImportItem>(), readText(text, "x.json").items)
        }
        for (text in listOf("<html><body>x</body></html>", "<gpx", "<gpx><wpt lat='1' lon='2'>")) {
            assertEquals(text, emptyList<ImportItem>(), readText(text, "x.gpx").items)
        }
        assertEquals(emptyList<ImportItem>(), readText("<kml>" + "<a>".repeat(5000), "x.kml").items)
        assertEquals(emptyList<ImportItem>(), readText("Late lunch, long walk, notes\nwith us, on Sunday,", "x.csv").items)
    }

    // ---- our own export ----

    @Test
    fun `keeps lists, home, work, labels and notes in our own files`() {
        val places = listOf(
            SavedPlace(
                Place(
                    id = "n123", name = "Bar \"<Muster & Co>\"", lngLat = LngLat(6.5, 50.5), address = "Musterstr. 1",
                    category = "amenity=bar", osmType = "node", osmId = 123,
                ),
                note = "first line\n<b>second</b>", list = "🏖️ Holiday", moreLists = listOf("Food", "user"), label = PlaceLabel.WORK,
            ),
            SavedPlace(Place(id = "pin:6.750000,50.250000", name = "Garden", lngLat = LngLat(6.75, 50.25), approximate = true), ownLabel = "👵 Granny"),
            SavedPlace(
                Place(
                    id = "overture:a1", name = "Zahnarzt", lngLat = LngLat(7.0612, 50.8853),
                    tags = mapOf("overture:source" to "Foursquare", "overture:id" to "a1"),
                ),
                list = "user",
            ),
        )
        for (write in listOf(::toGPX, ::toGeoJSON)) assertEquals(places, toSaved(readText(write(places), "backup").items))
    }

    @Test
    fun `isn't confused by a table that begins like a ZIP, numbers of lists, or an open comment`() {
        val trip = read("Trip.csv", "PK,Name,Lat,Lon,Listing ID,Group_ID,ListId\n1,A,50,6,77,8,9".toByteArray())
        assertEquals(listOf("A" to listOf("Trip")), trip.items.map { it.name to it.extra.lists })
        assertEquals(emptyList<ImportItem>(), read("x.kml", " <!-- <kml>".toByteArray()).items)
        assertTrue(parseTracks(" <!-- <gpx>").isEmpty())
    }

    @Test
    fun `overlapping lists count each change once and a repeat offers no changes`() {
        val start = "name,lat,lon\nStation,52.3779,4.8971\n"
        val west = PickedFile("West.csv") { (start + "Viewpoint,52.38,4.90").byteInputStream() }
        val east = PickedFile("East.csv") { (start + "Pier,52.3822,4.9002").byteInputStream() }
        val review = ImportReview(readFiles(listOf(west, east)))
        val choice = ImportChoice(review, emptyList())
        assertEquals(3, choice.count)
        val merged = mergePlaces(emptyList(), choice.places)
        assertEquals(listOf("West", "East"), merged.saved.first().lists)
        val again = ImportChoice(ImportReview(readFiles(listOf(west))), merged.saved)
        assertEquals(0, again.count)
    }

    @Test
    fun `what the review would save is also right after a lookup that found nothing`() {
        val review = ImportReview(read("a.csv", "name,lat,lon\nA,50,6".toByteArray()))
        val saved = listOf(SavedPlace(Place("n1", "B", LngLat(7.0, 51.0))))
        val choice = ImportChoice(review, saved)
        // (the same items in another list)
        assertTrue(choice.isOf(review.copy(items = review.items.map { it.copy() }), saved.toList()))
        assertFalse(choice.isOf(review.copy(items = review.items.map { it.copy(name = "C") }), saved))
        assertFalse(choice.isOf(review.copy(leftOut = setOf("a")), saved))
        assertFalse(choice.isOf(review, emptyList()))
    }

    @Test
    fun `says when a file can't be read, and reads the others`() {
        val good = PickedFile("Good.csv") { "name,lat,lon\nA,50,6".byteInputStream() }
        // (the app a file is from can do anything)
        for (bad in listOf<() -> java.io.InputStream?>({ null }, { error("gone") }, { throw SecurityException() }, { throw java.io.IOException() })) {
            val result = readFiles(listOf(PickedFile("x", bad), good))
            assertEquals(listOf("A") to true, names(result) to result.damaged)
        }
        assertFalse(readFiles(listOf(good)).damaged)
        assertThrows(CancellationException::class.java) { readFiles(listOf(good)) { throw CancellationException() } }
    }

    // ---- ZIP files ----

    @Test
    fun `reports an unreadable ZIP entry and keeps the ones on either side`() {
        val row = "name,lat,lon\nA,50,6".toByteArray()
        val whole = zip("Good.csv" to row, "Bad.csv" to row, "Lost.csv" to row)
        assertFalse(read("x.zip", whole).damaged)
        val second = String(whole, Charsets.ISO_8859_1).indexOf("PK\u0003\u0004", 4)
        // encrypted, and packed in a way not known here
        for ((at, value) in listOf(6 to 1, 8 to 99)) {
            val result = read("x.zip", whole.copyOf().also { it[second + at] = value.toByte() })
            assertEquals(listOf("Good", "Lost") to true, result.items.map { it.extra.lists.single() } to result.damaged)
        }
        // a file in it that ends in the middle doesn't hide the next one
        val cut = read("x.zip", zip("cut.json" to """{"type":"FeatureCollection","features":[""".toByteArray(), "Good.csv" to row))
        assertEquals(listOf("A") to true, names(cut) to cut.damaged)
    }

    @Test
    fun `a damaged photo in Takeout leaves the same review as the separate place files plus a warning`() {
        val list = "Takeout/Saved/Lisbon trip.csv" to fixture("Lisbon trip.csv")
        val photo = "Takeout/Photos/IMG.jpg" to "a photo".toByteArray()
        val stars = "Takeout/Maps (your places)/Saved Places.json" to fixture("Saved Places.json")
        val map = "Takeout/My Maps/Road trip.kmz" to zip("doc.kml" to fixture("my-maps.kml"))
        val separate = readFiles(listOf(list, stars, map).map { (name, data) -> PickedFile(name) { data.inputStream() } })
        val whole = zip(list, photo, stars, map, stored = setOf(photo.first))
        assertEquals(9, separate.items.size)
        assertFalse(separate.damaged)
        assertEquals(separate, read("takeout.zip", whole))

        // A stored photo with a bad checksum. Even a header signature in it isn't an entry.
        val start = String(whole, Charsets.ISO_8859_1).indexOf("a photo")
        "PK\u0003\u0004".toByteArray().copyInto(whole, start)
        val review = ImportReview(read("takeout.zip", whole))
        assertEquals(separate.copy(damaged = true), review.read)
        assertEquals(LngLat(6.5, 50.5), review.lists.getValue("Lisbon trip").first().lngLat)
    }

    @Test
    fun `ZIP recovery still checks each entry and uses the rest of the same import budget`() {
        val row = "name,lat,lon\nA,50,6".toByteArray()
        val files = zip(
            "First.csv" to row, "Bad.csv" to row, "Later.csv" to row,
            "Again.csv" to row, "Photos.jpg" to ByteArray(5_000_000), "Last.csv" to row,
            stored = setOf("Photos.jpg"),
        )
        val text = String(files, Charsets.ISO_8859_1)
        for (name in listOf("Bad.csv", "Again.csv")) files[text.indexOf(name) - 30 + 6] = 1 // encrypted
        val read = read("export.zip", files)
        assertTrue(read.damaged)
        assertEquals(listOf("First", "Later", "Last"), read.items.map { it.extra.lists.single() })
        val limited = read("export.zip", files, maxTotal = 2 * row.size)
        assertTrue(limited.tooBig)
        assertEquals(listOf("First", "Later"), limited.items.map { it.extra.lists.single() })
    }

    @Test
    fun `keeps earlier places when recovery is impossible and allows cancelling the retry`() {
        val row = "name,lat,lon\nA,50,6".toByteArray()
        val files = zip("First.csv" to row, "Bad.csv" to row, "Last.csv" to row)
        files[String(files, Charsets.ISO_8859_1).indexOf("Bad.csv") - 30 + 6] = 1
        val first = read("First.csv", row).copy(damaged = true)
        assertEquals(first, read("cut.zip", files.copyOf(files.size - 22)))
        var opens = 0
        val once = PickedFile("once.zip") { if (opens++ == 0) files.inputStream() else null }
        assertEquals(first, readFiles(listOf(once)))
        val retry = PickedFile("retry.zip") { opens++; files.inputStream() }
        opens = 0
        assertThrows(CancellationException::class.java) {
            readFiles(listOf(retry)) { if (opens > 1) throw CancellationException() }
        }
    }

    @Test
    fun `finds the places among everything else in Google Takeout`() {
        val takeout = zip(
            "Takeout/Photos/IMG_1.jpg" to "not looked at".toByteArray(),
            "Takeout/Saved/Lisbon trip.csv" to fixture("Lisbon trip.csv"),
            "Takeout/Saved/Films.csv" to "Title,Note,URL,Tags,Comment\nA film,,https://www.google.com/search?q=x,,".toByteArray(),
            "Takeout/Maps (your places)/Saved Places.json" to fixture("Saved Places.json"),
            "Takeout/Maps/Meine Orte/Benannte Orte.json" to fixture("Labelled places.json"),
            "Takeout/Timeline/Records.json" to """{"locations":[]}""".toByteArray(),
            "Takeout/Broken.kml" to "<kml".toByteArray(),
            "Takeout/My Maps/Road trip.kmz" to zip("doc.kml" to fixture("my-maps.kml")),
            stored = setOf("Takeout/Maps (your places)/Saved Places.json"),
        )
        val result = read("takeout.zip", takeout)
        assertEquals(
            listOf(
                "Café Beispiel, West", "Dropped pin", "Miradouro Inventado", "Short link", "Café Beispiel",
                "Musterweg 2, 50001 Beispielstadt", "Musterstr. 7", "Büroallee 8", "Gartenweg 9", "Bistro Muster",
                "Weinstube &big; Beispiel", "In a nameless folder",
            ),
            names(result),
        )
        assertTrue(result.shapes)
        // the list's café is a starred place too (255 is 0xff), which has the exact coordinates
        val cafe = result.items[0]
        assertEquals(Triple(LngLat(6.5, 50.5), false, listOf("Lisbon trip")), Triple(cafe.lngLat, cafe.approximate, cafe.extra.lists))
        assertEquals(PlaceLabel.HOME, result.items[6].extra.label)
    }

    @Test
    fun `reads a KMZ, the names in it, and nothing from a damaged ZIP`() {
        val kmz = zip("doc.kml" to fixture("organic-maps.kml"))
        assertEquals(listOf("Mustersee"), names(read("list.kmz", kmz)))
        assertEquals(emptyList<String>(), names(read("cut.kmz", kmz.copyOfRange(0, 200))))
        assertEquals(emptyList<String>(), names(read("cut.kmz", kmz.copyOfRange(0, 300) + kmz.copyOfRange(400, kmz.size))))
        val umlaut = read("x.zip", zip("Orte in Köln.csv" to "name,lat,lon\nA,50,6".toByteArray()))
        assertEquals(listOf("Orte in Köln"), umlaut.items[0].extra.lists)
    }

    @Test
    fun `stops at what is too big, one file or all together`() {
        val good = "Good.csv" to "name,lat,lon\nA,50,6".toByteArray()
        val bomb = read("bomb.zip", zip("Bomb.csv" to ("Title,Note,URL\n" + "x".repeat(MAX_FILE_BYTES)).toByteArray(), good))
        assertEquals(listOf("A") to true, names(bomb) to bomb.tooBig)
        val many = zip(*Array(5) { "$it.csv" to good.second })
        val limited = read("many.zip", many, maxFile = 1000, maxTotal = 60)
        assertEquals(3 to true, limited.items.size to limited.tooBig)
        val big = ("name,lat,lon\n" + "A,50,6\n".repeat(50)).toByteArray()
        fun after(ending: String) = names(read("again.zip", zip("1.$ending" to big, "2.$ending" to big, good), maxFile = 100, maxTotal = 200))
        assertEquals(emptyList<String>(), after("csv"))
        // but not the user's own ZIPs and photos in an export
        assertEquals(listOf("A"), after("zip"))
    }

    // ---- Google's links ----

    @Test
    fun `tells links to places from what else is saved on a list`() {
        for (link in listOf(
            "https://www.google.com/maps/place/X/data=!4m2!3m1!1s0x1:0x2", "https://www.google.co.uk/maps/search/50.1,6.2",
            "http://maps.google.com/?cid=123", "https://maps.app.goo.gl/abc", "https://goo.gl/maps/abc",
        )) assertTrue(link, isMapsLink(link))
        for (link in listOf(
            "https://www.google.com/search?q=maps", "https://www.google.com/shopping/product/1", "https://example.com/maps/place/X",
            "https://google.com.example.com/maps/place/X", "",
        )) assertFalse(link, isMapsLink(link))
    }

    @Test
    fun `takes exact coordinates from a link, never the middle of the map`() {
        assertEquals(Linked(LngLat(-6.25, 50.5)), readLink("https://www.google.com/maps/search/50.5%2C+-6.25"))
        assertEquals(Linked(LngLat(6.25, 50.5)), readLink("https://maps.google.com/?q=50.5,6.25"))
        assertEquals(Linked(name = "Muster"), readLink("https://www.google.com/maps/place/Muster/@50.1,6.2,17z"))
        assertEquals(Linked(), readLink("https://maps.google.com/?q=0,0"))
        assertEquals(Linked(name = "100%"), readLink("https://www.google.com/maps/place/100%/"))
    }

    @Test
    fun `reads the cell in a feature id, near the place, not at it`() {
        fun at(hex: String) = cellCenter(hex)?.let { "%.3f %.3f".format(Locale.ROOT, it.lon, it.lat) }
        assertEquals("13.378 52.516", at("47a851c655f20989")) // Brandenburg Gate
        assertEquals("-73.985 40.748", at("89c259a9b3117469")) // Empire State Building
        assertEquals("151.214 -33.858", at("6b12ae665e892fdd")) // Sydney Opera House
        assertNull(cellCenter("0"))
        assertNull(cellCenter("ffffffffffffffff"))
    }

    // ---- text ----

    @Test
    fun `reads CSV with quotes, line breaks and empty cells`() {
        assertEquals(
            listOf(listOf("a", "b \"c\", d\ne", ""), listOf("", "x"), listOf("open")),
            readRows("a,\"b \"\"c\"\", d\ne\",\r\n,x\n\"open", ','),
        )
    }

    @Test
    fun `reads XML that is almost right`() {
        val seen = ArrayList<String>()
        readXml(
            """<a x='1>2' y="&#99999999;"><b>1 & 2 &lt;<c></b><d/>&#x41;<![CDATA[<e>]]></a>""",
            object : XmlReader {
                override fun open(name: String, attr: (String) -> String?, parent: String) {
                    seen += name + if (name == "a") attr("x") else ""
                }

                override fun close(name: String, text: String, parent: String) {
                    seen += "/$name:$text"
                }
            },
        )
        assertEquals(listOf("a1>2", "b", "c", "/c:", "/b:1 & 2 <", "d", "/d:", "/a:A<e>"), seen)
    }

    @Test
    fun `makes text of HTML`() {
        assertEquals("a < b", plainText("a < b"))
        assertEquals("One two\nthree", plainText("<p>One&nbsp;<b>two</b></p><p>three<style>p{}</style></p>"))
        assertEquals("", plainText("<script>alert(1)"))
    }

    // ---- what is saved ----

    private fun item(name: String, extra: Extra = Extra(), found: Place? = null) = ImportItem(name, LngLat(6.5, 50.5), extra = extra, found = found)

    @Test
    fun `saves the place the search found, with the user's list and note`() {
        val found = Place(id = "N1", name = "Café Beispiel", lngLat = LngLat(6.6, 50.6))
        val extra = Extra(lists = listOf("Food"), note = "n", address = "from the file")
        assertEquals(
            listOf(SavedPlace(found, list = "Food", note = "n")),
            toSaved(listOf(item("Beispiel", extra, found), ImportItem("Nowhere"))),
        )
    }

    @Test
    fun `puts the place already saved there under that name on the list`() {
        val saved = listOf(SavedPlace(Place(id = "N1", osmType = "node", osmId = 1, name = "Café Beispiel", lngLat = LngLat(6.5001, 50.5))))
        val imported = toSaved(listOf(item("Café Beispiel", Extra(lists = listOf("Food")))), saved)
        assertEquals(listOf(saved[0].copy(list = "Food")), mergePlaces(saved, imported).saved)
    }

    @Test
    fun `uses the first saved match within 30 m even across a latitude boundary`() {
        val name = "Café West"
        val saved = listOf(
            SavedPlace(Place(id = "far", name = name, lngLat = LngLat(6.5, 50.50027))), // just over 30 m
            SavedPlace(Place(id = "other", name = "Café East", lngLat = LngLat(6.5, 50.5))),
            SavedPlace(Place(id = "N7", name = "CAFÉ-WEST", lngLat = LngLat(6.5, 50.500269), osmType = "node", osmId = 7)),
            SavedPlace(Place(id = "tie", name = name, lngLat = LngLat(6.5, 50.499731))),
            SavedPlace(Place(id = "closer", name = name, lngLat = LngLat(6.5, 50.5))),
        )
        val imported = toSaved(
            listOf(
                item(name),
                item(name).copy(approximate = true),
                item(name, Extra(osmType = "way", osmId = 8)),
                item(name, Extra(tags = mapOf("overture:id" to "a1"))),
            ),
            saved,
        )
        assertEquals(Place(id = "N7", name = name, lngLat = LngLat(6.5, 50.5), osmType = "node", osmId = 7), imported.first().place)
        assertEquals(listOf("N7", "pin:6.500000,50.500000", "w8", "overture:a1"), imported.map { it.place.id })
    }

    @Test
    fun `does not scan every saved place for every pin in a second export`() {
        fun at(i: Int) = LngLat(6 + (i / 100) / 100.0, 50 + (i % 100) / 1000.0)
        val stops = List(1500) { SavedPlace(Place(id = "N$it", name = "Water", lngLat = at(it))) }
        val saved = object : AbstractList<SavedPlace>() {
            var reads = 0
            override val size = stops.size
            override fun get(index: Int) = stops[index].also { reads++ }
        }
        toSaved(listOf(item("Water").copy(approximate = true)), saved)
        assertTrue(saved.reads <= saved.size) // only the names for pin ids
        saved.reads = 0
        val pins = List(1000) { ImportItem("Water", at(1000 + it)) }
        val imported = toSaved(pins, saved)
        assertEquals("N1000", imported.first().place.id)
        assertEquals("pin:6.190000,50.099000", imported.last().place.id)
        assertTrue("saved places read ${saved.reads} times", saved.reads <= 2 * saved.size)
    }

    @Test
    fun `saves a place next to one of another name at the same spot`() {
        val saved = listOf(SavedPlace(Place(id = "pin:6.500000,50.500000", name = "Muster GmbH", lngLat = LngLat(6.5, 50.5))))
        val work = item("Musterstr. 7", Extra(lists = listOf("L"), label = PlaceLabel.WORK))
        val merged = mergePlaces(saved, toSaved(listOf(work), saved)).saved
        assertEquals(saved[0], merged[0])
        assertEquals(Triple("Musterstr. 7", "L", PlaceLabel.WORK), Triple(merged[1].place.name, merged[1].list, merged[1].label))
    }

    @Test
    fun `keeps two places at one spot apart, the same way each time`() {
        val twice = toSaved(listOf(item("Dentist"), item("Kiosk"), item("Dentist")))
        val merged = mergePlaces(emptyList(), twice)
        assertEquals(listOf("Dentist", "Kiosk"), merged.saved.map { it.place.name })
        assertSame(merged.saved, mergePlaces(merged.saved, twice).saved)
    }

    // ---- the review ----

    @Test
    fun `a place is shown on every list but chosen once with just the checked lists`() {
        val cathedral = SavedPlace(
            Place("w4532022", "Kölner Dom", LngLat(6.9583, 50.9413), osmType = "way", osmId = 4532022),
            note = "Meet at 11", ownLabel = "Meeting point", list = "Sightseeing", moreLists = listOf("Weekend"),
        )
        val cafe = SavedPlace(Place("n7", "Café", LngLat(6.96, 50.94), osmType = "node", osmId = 7), list = "Weekend")
        val places = listOf(cathedral, cafe)
        for (write in listOf(::toGPX, ::toGeoJSON)) {
            val review = ImportReview(read("backup", write(places).toByteArray()))
            fun chosen(vararg skip: String) = review.copy(leftOut = skip.toSet()).chosen(emptyList())
            assertEquals(listOf("Kölner Dom", "Café"), review.lists.getValue("Weekend").map { it.name })
            assertEquals(places, chosen())
            assertEquals(listOf(cathedral.copy(moreLists = emptyList())), chosen("Weekend"))
            assertEquals(listOf(cathedral.copy(list = "Weekend", moreLists = emptyList()), cafe), chosen("Sightseeing"))
            assertTrue(chosen("Weekend", "Sightseeing").isEmpty())
        }
    }

    @Test
    fun `a list that is never first can be imported without replacing local lists or notes`() {
        val saved = listOf(SavedPlace(Place("N123", "Café", LngLat(6.5, 50.5), osmType = "node", osmId = 123), list = "Food", note = "My note"))
        val review = ImportReview(read("places.gpx", fixture("openwebmap.gpx")), leftOut = setOf("🏖️ Holiday", "Food", ""))
        assertEquals(1, review.lists.getValue("Friends").size)
        val merged = mergePlaces(saved, review.chosen(saved))
        assertEquals(listOf(saved.single().copy(moreLists = listOf("Friends"))), merged.saved)
        assertEquals(1, merged.updated)
    }

    @Test
    fun `a rough Takeout pin has no card address`() {
        val file = "Lisbon trip.csv"
        val review = ImportReview(read(file, fixture(file)))
        val selected = review.copy(wanted = setOf(review.rough.single().index))
        val choice = ImportChoice(selected, emptyList())
        assertEquals(2, choice.count)
        assertEquals(0, ImportChoice(selected, choice.places).count)
        val pin = choice.places.single { it.place.name == "Café Beispiel, West" }.place
        assertTrue(isApproximate(pin))
        assertNull(pin.address)
        assertNull(cardAddress(pin, null, "en"))
        val old = pin.copy(approximate = false, address = "Ungefähre Position")
        assertTrue(isApproximate(old))
        assertNull(cardAddress(old, null, "en"))
        assertEquals("Rua 1", cardAddress(pin.copy(address = "Rua 1"), null, "en")?.text)
    }

    @Test
    fun `sorts places for the review and saves only what is chosen`() {
        val near = ImportItem("Rough", LngLat(6.0, 50.0), approximate = true, extra = Extra(lists = listOf("Food")))
        val review = ImportReview(
            Imported(listOf(item("A", Extra(lists = listOf("Food"))), near, ImportItem("Lost"), item("B"), ImportItem("At home", extra = Extra(address = "Musterstr. 1")))),
        )
        assertEquals(setOf("Food", ""), review.lists.keys)
        assertEquals(listOf(1), review.rough.map { it.index })
        assertEquals(listOf("Lost", "At home"), review.missing.map { it.name })
        assertEquals(2, review.open)
        assertEquals(listOf("A", "B"), review.chosen(emptyList()).map { it.place.name })
        val chosen = review.copy(leftOut = setOf("Food"), wanted = setOf(1)).chosen(emptyList())
        assertEquals(listOf("B" to false, "Rough" to true), chosen.map { it.place.name to it.place.approximate })
        assertNull(chosen.last().list)
    }
}
