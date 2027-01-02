package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.at
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/** Port of the web app's place/mangrove.test.ts and reviewKeys.test.ts, plus the phone's own parts (keystore signature, requests). */
class ReviewsTest {
    /** A plain key pair, as the keystore's key would sign. */
    private class TestKey : ReviewKey {
        private val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        override val publicKey = pair.public as ECPublicKey
        override fun sign(data: ByteArray): ByteArray =
            Signature.getInstance("SHA256withECDSA").run {
                initSign(pair.private)
                update(data)
                sign()
            }
    }

    private fun part(jwt: String, i: Int) =
        Json.parseToJsonElement(String(Base64.getUrlDecoder().decode(jwt.split(".")[i]))).jsonObject

    /** What the places service checks first (apps/places/src/reviews.ts): the jwk's key signed it. */
    private fun verifies(jwt: String): Boolean {
        val (h, p, s) = jwt.split(".")
        val key = ReviewsTestKeys.fromJwk(part(jwt, 0).getValue("jwk").jsonPrimitive.content)
        return Signature.getInstance("SHA256withECDSAinP1363Format").run {
            initVerify(key)
            update("$h.$p".toByteArray())
            verify(Base64.getUrlDecoder().decode(s))
        }
    }

    @Test
    fun `converts stars the way Mangrove does (one star is 0, five are 100)`() {
        assertEquals(listOf(0, 25, 50, 75, 100), (1..5).map(::starsToRating))
        assertEquals(1.0, ratingToStars(0.0), 0.0)
        assertEquals(5.0, ratingToStars(100.0), 0.0)
    }

    @Test
    fun `puts the name in the geo subject, encoded`() {
        assertEquals(
            "geo:50.940000,6.950000?q=Caf%C3%A9%20M%C3%BCller%20%26%20Co&u=30",
            geoSubject(" Café Müller & Co ", LngLat(6.95, 50.94)),
        )
    }

    @Test
    fun `signs reviews of the same shape as the browser's`() {
        val now = 1_790_000_000_000L
        val draft = ReviewDraft("Kölner Dom", LngLat(6.9583, 50.9413), stars = 5, opinion = "  Worth the climb. ", nickname = "Ann", osm = "way/4532022")
        val jwt = signReview(draft, TestKey(), "https://openwebmap.example", now)
        assertTrue(verifies(jwt))
        val header = part(jwt, 0)
        assertEquals("ES256", header["alg"].text)
        assertTrue(header["kid"].text!!.startsWith("-----BEGIN PUBLIC KEY-----"))
        val payload = part(jwt, 1)
        assertEquals("geo:50.941300,6.958300?q=K%C3%B6lner%20Dom&u=30", payload["sub"].text)
        assertEquals(1_790_000_000, payload.getValue("iat").jsonPrimitive.int)
        assertEquals(100, payload.getValue("rating").jsonPrimitive.int)
        assertEquals("Worth the climb.", payload["opinion"].text)
        assertEquals("https://openwebmap.example", payload.at("metadata", "client_id").text)
        assertEquals("Ann", payload.at("metadata", "nickname").text)
        assertEquals("way/4532022", payload.at("metadata", "osm_id").text)

        // tampered payload: the signature no longer matches
        val (h, _, s) = jwt.split(".")
        val forged = Base64.getUrlEncoder().withoutPadding().encodeToString(payload.toString().replace("\"rating\":100", "\"rating\":0").toByteArray())
        assertFalse(verifies("$h.$forged.$s"))

        // an opinion only: no rating, no empty nickname
        val opinionOnly = part(signReview(draft.copy(stars = null, nickname = " "), TestKey(), "x", now), 1)
        assertNull(opinionOnly["rating"])
        assertNull(opinionOnly.at("metadata", "nickname"))
    }

    @Test
    fun `turns Java's DER signatures into r and s of 32 bytes each`() {
        // r with a leading zero byte (its top bit set), s shorter than 32 bytes
        val r = ByteArray(33).also { it[1] = 0x80.toByte(); it[32] = 1 }
        val s = ByteArray(31) { 7 }
        val der = byteArrayOf(0x30, (2 + 33 + 2 + 31).toByte(), 0x02, 33) + r + byteArrayOf(0x02, 31) + s
        val jose = derToJose(der)
        assertEquals(64, jose.size)
        assertEquals(0x80.toByte(), jose[0])
        assertEquals(0.toByte(), jose[32])
        assertEquals(7.toByte(), jose[33])
    }

    @Test
    fun `reviews are for places you visit, filed under the local name`() {
        val cafe = Place("n1", "Cologne Cathedral", LngLat(6.9583, 50.9413), category = "amenity=place_of_worship", osmType = "way", osmId = 4532022, tags = mapOf("name" to "Kölner Dom"))
        assertTrue(reviewable(cafe))
        assertEquals("Kölner Dom", reviewName(cafe))
        assertEquals("way/4532022", osmRef(cafe))
        assertFalse(reviewable(cafe.copy(category = "place=city")))
        assertFalse(reviewable(cafe.copy(category = "boundary=administrative")))
        assertFalse(reviewable(cafe.copy(isPin = true)))
    }

    @Test
    fun `asks for the reviews by name, spot and object, with the shown name as an alternative`() = runTest {
        val http = FakeHttp()
        http.on("/api/places/v1/reviews") {
            ok("""{"reviews":[{"rating":75,"opinion":"Nice","nickname":"Bo","date":"2026-11-02T10:00:00Z"}],"count":1,"average":75,"source":"Mangrove Reviews","license":"CC BY 4.0"}""")
        }
        val dom = Place("w1", "Cologne Cathedral", LngLat(6.9583, 50.9413), osmType = "way", osmId = 4532022, tags = mapOf("name" to "Kölner Dom"))
        val answer = PlacesApi(http) { "en" }.reviews(dom)!!
        assertEquals(75, answer.reviews.single().rating)
        val asked = http.requests.single()
        assertEquals("Kölner Dom", asked.param("name"))
        assertEquals("Cologne Cathedral", asked.param("alt"))
        assertEquals("50.941300", asked.param("lat"))
        assertEquals("way/4532022", asked.param("osm"))
        assertNull(asked.param("city"))
        // the town, when the search named it ("Rijksmuseum Amsterdam")
        PlacesApi(http) { "en" }.reviews(dom.copy(city = "Köln"))
        assertEquals("Köln", http.requests.last().param("city"))
    }

    @Test
    fun `card and summary send the tagged article without changing the name used to publish`() = runTest {
        val tag = "de:Zoologischer Garten Berlin"
        val zoo = Place("W9393789", "Berlin Zoo", LngLat(13.339231, 52.508449), osmType = "way", osmId = 9393789, tags = mapOf("wikipedia" to tag))
        val http = FakeHttp()
        http.on("/api/places/v1/reviews") { ok("""{"count":0}""") }
        PlacesApi(http) { "en" }.reviews(zoo)
        assertEquals(tag, http.requests.single().param("wikipedia"))
        val row = Json.parseToJsonElement(summaryBody(listOf(zoo))).jsonObject.getValue("places").jsonArray.single()
        assertEquals(tag, row.jsonObject["wikipedia"].text)
        assertEquals("Berlin Zoo", reviewName(zoo))
    }

    @Test
    fun `marks a rating at the end of a trip as a first-hand visit`() {
        val draft = ReviewDraft("Café Reichard", LngLat(6.9578, 50.9418), stars = 4, osm = "node/1", visited = true)
        val payload = part(signReview(draft, TestKey(), "x", 1_790_000_000_000L), 1)
        assertEquals("true", payload.at("metadata", "is_personal_experience").text)
        assertNull(part(signReview(draft.copy(visited = false), TestKey(), "x", 1_790_000_000_000L), 1).at("metadata", "is_personal_experience"))
    }

    @Test
    fun `asks after a trip about a place of OSM once, until it's rated here, and never once turned off`() {
        val cafe = Place("N1", "Café Reichard", LngLat(6.9578, 50.9418), category = "amenity=cafe", osmType = "node", osmId = 1)
        assertTrue(askAfterArrival(cafe, promptOff = false, rated = emptyList()))
        // an address or a pin has no OSM object to file the review under
        assertFalse(askAfterArrival(cafe.copy(osmType = null, osmId = null), promptOff = false, rated = emptyList()))
        assertFalse(askAfterArrival(cafe.copy(category = "place=town"), promptOff = false, rated = emptyList()))
        // a house or a street: a trip home, not a visit to rate
        assertFalse(askAfterArrival(cafe.copy(category = "building=yes"), promptOff = false, rated = emptyList()))
        assertFalse(askAfterArrival(cafe.copy(category = "highway=residential"), promptOff = false, rated = emptyList()))
        val rated = withRated(listOf("way/2", "node/1"), "node/1")
        assertEquals(listOf("node/1", "way/2"), rated)
        assertFalse(askAfterArrival(cafe, promptOff = false, rated = rated))
        assertFalse(askAfterArrival(cafe, promptOff = true, rated = emptyList()))
        assertEquals(300, withRated((1..400).map { "node/$it" }, "way/1").size)
    }

    @Test
    fun `reads the OSM stars of places to stay, and nothing else`() {
        assertEquals(HotelClass(4.0, superior = false), hotelClass("tourism=hotel", "4"))
        assertEquals(HotelClass(4.0, superior = true), hotelClass("tourism=hotel", "4S"))
        assertEquals(HotelClass(3.5, superior = false), hotelClass("tourism=guest_house", "3,5"))
        assertEquals(HotelClass(3.0, superior = true), hotelClass("tourism=hotel", " 3 Superior "))
        // on a restaurant `stars` may be Michelin's or anything else
        assertNull(hotelClass("amenity=restaurant", "2"))
        assertNull(hotelClass("tourism=hotel", "yes"))
        assertNull(hotelClass("tourism=hotel", "7"))
        assertNull(hotelClass("tourism=hotel", null))
        assertEquals(4.2, starsOf(80.0), 0.0)
    }

    @Test
    fun `asks for a list's summaries 50 places at a time, with the town, and only once`() = runTest {
        val http = FakeHttp()
        http.on("/api/places/v1/reviews/summary") { req ->
            val n = Json.parseToJsonElement(req.body!!).jsonObject.getValue("places").let { it as kotlinx.serialization.json.JsonArray }.size
            // the first place has three reviews, the rest none
            ok("""{"summaries":[{"count":3,"average":80}${",null".repeat(n - 1)}]}""")
        }
        val places = (1..60).map { Place("N$it", "Café $it", LngLat(6.95, 50.94), category = "amenity=cafe", osmType = "node", osmId = it.toLong(), city = "Köln") } +
            Place("T", "Köln", LngLat(6.95, 50.94), category = "place=city")
        val api = PlacesApi(http) { "en" }
        val found = api.reviewSummaries(places)
        assertEquals(mapOf("N1" to ReviewSummary(3, 80.0), "N51" to ReviewSummary(3, 80.0)), found)
        val asked = http.to("/api/places/v1/reviews/summary")
        assertEquals(2, asked.size)
        val first = asked[0].json.getValue("places").let { it as kotlinx.serialization.json.JsonArray }
        assertEquals(50, first.size)
        assertEquals("Köln", first[0].jsonObject["city"].text)
        assertEquals("node/1", first[0].jsonObject["osm"].text)
        // a town isn't asked about; the list shown again isn't asked for again
        assertEquals(found, api.reviewSummaries(places))
        assertEquals(2, http.to("/api/places/v1/reviews/summary").size)
    }

    @Test
    fun `an edit repeats what the form doesn't show`() {
        val now = 1_790_000_000_000L
        val id = "a".repeat(86)
        val images = """[{"src":"https://files.mangrove.reviews/${"b".repeat(43)}","label":"Nave"}]"""
        val original = lenientJson.decodeFromString<ReviewOriginal>(
            """{"iat":${now / 1000 - 3600},"rating":90,"opinion":"Worth\nthe climb.","images":$images,
               "metadata":{"client_id":"https://mangrove.reviews","nickname":"Ann","osm_id":"way/4532022","is_personal_experience":true,"age":40}}""",
        )
        val same = ReviewChange(5, "Worth\nthe climb. ", "Ann")
        val key = TestKey()
        fun edit(change: ReviewChange, of: ReviewOriginal = original) = signEdit(id, of, change, key, "https://openwebmap.example", now)
        // (Mangrove refuses an edit that changes nothing)
        assertNull(edit(same))

        val jwt = edit(same.copy(opinion = "Worth\nthe queue."))!!
        assertTrue(verifies(jwt))
        assertEquals(key.kid, part(jwt, 0)["kid"].text)
        // five stars on the form, but not touched: the finer rating stays
        assertEquals(
            Json.parseToJsonElement(
                """{"sub":"urn:maresi:$id","action":"edit","iat":${now / 1000},"rating":90,"opinion":"Worth\nthe queue.","images":$images,
                   "metadata":{"client_id":"https://openwebmap.example","nickname":"Ann","osm_id":"way/4532022","is_personal_experience":true,"age":40}}""",
            ),
            part(jwt, 1),
        )

        // other stars, and the name taken off
        val stars = part(edit(same.copy(stars = 2, nickname = " "))!!, 1)
        assertEquals(25, stars.getValue("rating").jsonPrimitive.int)
        assertFalse("nickname" in stars.getValue("metadata").jsonObject)
        // the newest edit counts at Mangrove, also when this phone's clock is behind
        val later = part(edit(same.copy(stars = 1), original.copy(iat = now / 1000 + 60))!!, 1)
        assertEquals("${now / 1000 + 61}", later["iat"].text)

        val gone = signDeletion(id, key, "x", now)
        assertTrue(verifies(gone))
        assertEquals(
            Json.parseToJsonElement("""{"sub":"urn:maresi:$id","action":"delete","iat":${now / 1000},"metadata":{"client_id":"x"}}"""),
            part(gone, 1),
        )
    }

    @Test
    fun `keys come back from a file, the web app's too`() {
        // the example key of RFC 7515 (A.3), as in reviewKeys.test.ts
        val rfc = StoredReviewKey(
            "EC", "P-256",
            "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
            "jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI",
        )
        val one = reviewKeyBackup(listOf(rfc))!!
        // what mangrove.reviews looks for in a key's file
        assertEquals("Mangrove private key", Json.parseToJsonElement(one).jsonObject["metadata"].text)
        assertEquals(listOf(rfc), parseReviewKeys(one))
        assertEquals(
            "-----BEGIN PUBLIC KEY-----MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEf83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEXH8UTNG72bfocs3+257rn0s2ldbqkLJK2KRiMohYjlrQ==-----END PUBLIC KEY-----",
            rfc.open()!!.kid,
        )
        val fresh = newReviewKey()
        assertEquals(listOf(rfc, fresh), parseReviewKeys(reviewKeyBackup(listOf(rfc, fresh))!!))
        assertTrue(verifies(signDeletion("a".repeat(86), fresh.open()!!, "x", 0)))

        // the halves of two keys, a public key, another curve, other files
        val mixed = rfc.copy(d = fresh.d)
        assertEquals(listOf(fresh), parseReviewKeys(reviewKeyBackup(listOf(mixed, fresh))!!))
        for (other in listOf(rfc.copy(d = ""), rfc.copy(crv = "P-384"), rfc.copy(x = "AA"), rfc.copy(x = "-".repeat(43))))
            assertEquals(emptyList<StoredReviewKey>(), parseReviewKeys(reviewKeyBackup(listOf(other))!!))
        for (text in listOf("", "null", "[]", "<gpx/>", """{"keys":[null,7]}""", """{"type":"FeatureCollection","features":[]}"""))
            assertEquals(emptyList<StoredReviewKey>(), parseReviewKeys(text))
    }

    @Test
    fun `shows a review's photos from our proxy only, and asks for the original by its id`() = runTest {
        val http = FakeHttp()
        val photo = "/api/places/v1/image/abc?src=https%3A%2F%2Ffiles.mangrove.reviews%2Fx"
        http.on("/api/places/v1/reviews") {
            ok("""{"reviews":[{"rating":75,"id":"i","kid":"k","photos":[{"url":"$photo","label":"Nave"},{"url":"https://example.org/a.jpg"}]}],"count":1}""")
        }
        val api = PlacesApi(http) { "en" }
        val review = api.reviews(Place("N1", "Dom", LngLat(6.95, 50.94)))!!.reviews.single()
        assertEquals(listOf(ReviewPhoto(photo, "Nave")), review.photos)
        assertEquals("i" to "k", review.id to review.kid)

        val id = "a".repeat(86)
        http.on("/api/places/v1/reviews/original/$id") { ok("""{"iat":7,"opinion":"a\nb","metadata":{}}""") }
        assertEquals("a\nb", api.reviewOriginal(id)!!.opinion)
        assertNull(api.reviewOriginal("../../summary"))
    }

    @Test
    fun `sends a problem as a note with the place's name in front`() = runTest {
        val http = FakeHttp()
        http.on("/api/places/v1/notes") { ok("""{"url":"https://www.openstreetmap.org/note/123"}""") }
        val api = PlacesApi(http) { "en" }
        val sent = api.reportProblem(LngLat(6.95, 50.94), noteText("Café Müller", "  Closed for good. "))
        assertEquals(NoteResult.Sent("https://www.openstreetmap.org/note/123"), sent)
        val body = http.requests.single().json
        assertEquals("Café Müller: Closed for good.", body["text"].text)
        assertEquals("50.94", body["lat"].text)

        http.on("/api/places/v1/notes") { HttpResponse(429, "{}") }
        assertEquals(NoteResult.TooMany, api.reportProblem(LngLat(6.95, 50.94), "x".repeat(20)))
        // an answer that points anywhere but https is no answer
        http.on("/api/places/v1/notes") { ok("""{"url":"javascript:alert(1)"}""") }
        assertEquals(NoteResult.Failed, api.reportProblem(LngLat(6.95, 50.94), "x".repeat(20)))
    }
}

/** The public key a JWT carries in its header, back as a Java key. */
private object ReviewsTestKeys {
    fun fromJwk(jwk: String): ECPublicKey {
        val o = Json.parseToJsonElement(jwk).jsonObject
        fun n(k: String) = java.math.BigInteger(1, Base64.getUrlDecoder().decode(o.getValue(k).jsonPrimitive.content))
        val params = java.security.AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
            .getParameterSpec(java.security.spec.ECParameterSpec::class.java)
        val spec = java.security.spec.ECPublicKeySpec(java.security.spec.ECPoint(n("x"), n("y")), params)
        return java.security.KeyFactory.getInstance("EC").generatePublic(spec) as ECPublicKey
    }
}
