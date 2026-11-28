package org.openwebmap.app.data

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The server address the user types into the settings (`normalizeServerUrl`). */
class ServerUrlTest {
    @Test
    fun `takes an https address as it is`() {
        assertEquals("https://maps.example.org", normalizeServerUrl("https://maps.example.org"))
        assertEquals("https://maps.example.org", normalizeServerUrl("  https://maps.example.org \n"))
        assertEquals("https://maps.example.org", normalizeServerUrl("HTTPS://Maps.Example.ORG"))
    }

    @Test
    fun `a bare host in the own network gets http, as a home server has no certificate`() {
        assertEquals("http://localhost:8080", normalizeServerUrl("localhost:8080"))
        assertEquals("http://192.168.1.20:8080", normalizeServerUrl("192.168.1.20:8080/"))
        assertEquals("http://nas.local/owm", normalizeServerUrl("nas.local/owm"))
        assertEquals("https://maps.example.org", normalizeServerUrl("maps.example.org"))
    }

    @Test
    fun `the map may only ask the configured server, on its scheme, host and port`() {
        fun url(text: String) = text.toHttpUrl()
        val server = "https://maps.example.org"
        assertTrue(onServer(url("https://maps.example.org/tiles/basemap.pmtiles"), server))
        assertTrue(onServer(url("https://maps.example.org:443/map-assets/fonts/a/0-255.pbf"), server))
        // where a redirect or a tampered style could point
        assertFalse(onServer(url("https://tiles.example.com/tiles/basemap.pmtiles"), server))
        assertFalse(onServer(url("http://maps.example.org/tiles/basemap.pmtiles"), server))
        assertFalse(onServer(url("https://maps.example.org:8443/tiles/basemap.pmtiles"), server))
        assertFalse(onServer(url("https://maps.example.org.evil.test/tiles/x"), server))
        // no server set: nothing is asked
        assertFalse(onServer(url("https://maps.example.org/tiles/basemap.pmtiles"), ""))
        assertTrue(onServer(url("http://localhost:8080/tiles/basemap.pmtiles"), "http://localhost:8080"))
    }

    @Test
    fun `adds https to a bare host`() {
        assertEquals("https://maps.example.org", normalizeServerUrl("maps.example.org"))
        assertEquals("https://maps.example.org:8443", normalizeServerUrl("maps.example.org:8443"))
        assertEquals("https://maps.example.org/owm", normalizeServerUrl("maps.example.org/owm/"))
    }

    @Test
    fun `drops trailing slashes`() {
        assertEquals("https://maps.example.org", normalizeServerUrl("https://maps.example.org/"))
        assertEquals("https://maps.example.org", normalizeServerUrl("https://maps.example.org///"))
        assertEquals("https://maps.example.org/owm", normalizeServerUrl("https://maps.example.org/owm/"))
    }

    @Test
    fun `keeps a port and a path prefix`() {
        assertEquals("https://maps.example.org:8443", normalizeServerUrl("https://maps.example.org:8443"))
        assertEquals("https://example.org/maps/owm", normalizeServerUrl("https://example.org/maps/owm"))
        assertEquals("http://localhost:8080/owm", normalizeServerUrl("http://localhost:8080/owm/"))
        // an escaped character of the path stays escaped
        assertEquals("https://example.org/my%20maps", normalizeServerUrl("https://example.org/my%20maps/"))
    }

    @Test
    fun `allows plain http to this device and to private networks`() {
        assertEquals("http://localhost:8080", normalizeServerUrl("http://localhost:8080"))
        assertEquals("http://localhost", normalizeServerUrl("http://LOCALHOST/"))
        assertEquals("http://127.0.0.1:8080", normalizeServerUrl("http://127.0.0.1:8080"))
        assertEquals("http://10.0.2.2:8080", normalizeServerUrl("http://10.0.2.2:8080"))
        assertEquals("http://192.168.1.20:8080", normalizeServerUrl("http://192.168.1.20:8080/"))
        assertEquals("http://172.16.0.5", normalizeServerUrl("http://172.16.0.5"))
        assertEquals("http://172.31.255.1", normalizeServerUrl("http://172.31.255.1"))
        assertEquals("http://nas.local:8080", normalizeServerUrl("http://nas.local:8080"))
    }

    @Test
    fun `refuses plain http to anything else`() {
        assertNull(normalizeServerUrl("http://maps.example.org"))
        assertNull(normalizeServerUrl("http://8.8.8.8"))
        assertNull(normalizeServerUrl("http://172.32.0.5"))
        assertNull(normalizeServerUrl("http://172.15.0.5"))
        assertNull(normalizeServerUrl("http://192.169.1.20"))
        assertNull(normalizeServerUrl("http://11.0.0.1"))
        // looks private, is not
        assertNull(normalizeServerUrl("http://192.168.1.300"))
        assertNull(normalizeServerUrl("http://192.168.1.20.example.org"))
        assertNull(normalizeServerUrl("http://localhost.example.org"))
        assertNull(normalizeServerUrl("http://nas.local.example.org"))
        assertNull(normalizeServerUrl("http://notlocalhost"))
    }

    @Test
    fun `refuses an address with a password, a query or a fragment`() {
        assertNull(normalizeServerUrl("https://user:secret@maps.example.org"))
        assertNull(normalizeServerUrl("https://user@maps.example.org"))
        assertNull(normalizeServerUrl("https://maps.example.org/?key=1"))
        assertNull(normalizeServerUrl("https://maps.example.org/owm?"))
        assertNull(normalizeServerUrl("https://maps.example.org/#map"))
    }

    @Test
    fun `refuses other schemes`() {
        assertNull(normalizeServerUrl("ftp://maps.example.org"))
        assertNull(normalizeServerUrl("file:///etc/hosts"))
        assertNull(normalizeServerUrl("javascript:alert(1)"))
        assertNull(normalizeServerUrl("content://org.openwebmap/x"))
        assertNull(normalizeServerUrl("ws://localhost:8080"))
    }

    @Test
    fun `refuses what is no address`() {
        assertNull(normalizeServerUrl(""))
        assertNull(normalizeServerUrl("   "))
        assertNull(normalizeServerUrl("/"))
        assertNull(normalizeServerUrl("not a url"))
        assertNull(normalizeServerUrl("https://"))
        assertNull(normalizeServerUrl("http://"))
        assertNull(normalizeServerUrl("https:///owm"))
        assertNull(normalizeServerUrl("https://maps.example.org:port"))
        assertNull(normalizeServerUrl("https://exa mple.org"))
    }

    @Test
    fun `a server at a private address or a home name is in the local network, this device is not`() {
        assertTrue(isLanServer("http://192.168.1.20:8080"))
        assertTrue(isLanServer("https://10.0.0.5"))
        assertTrue(isLanServer("http://maps.local"))
        assertFalse(isLanServer("http://localhost:8080"))
        assertFalse(isLanServer("http://127.0.0.1:8080"))
        assertFalse(isLanServer("https://maps.example.org"))
        assertFalse(isLanServer(""))
    }

    @Test
    fun `an address counts as local network when it is private, link-local or unique-local`() {
        fun v4(a: Int, b: Int, c: Int, d: Int) =
            java.net.InetAddress.getByAddress(byteArrayOf(a.toByte(), b.toByte(), c.toByte(), d.toByte()))
        fun v6(first: Int, second: Int) =
            java.net.InetAddress.getByAddress(ByteArray(16).also { it[0] = first.toByte(); it[1] = second.toByte(); it[15] = 1 })
        assertTrue(isLanAddress(v4(192, 168, 1, 5)))
        assertTrue(isLanAddress(v4(10, 1, 2, 3)))
        assertTrue(isLanAddress(v4(172, 20, 0, 1)))
        assertTrue(isLanAddress(v4(169, 254, 3, 4)))
        assertTrue(isLanAddress(v6(0xfd, 0x12)))
        assertTrue(isLanAddress(v6(0xfe, 0x80)))
        assertFalse(isLanAddress(v4(127, 0, 0, 1)))
        assertFalse(isLanAddress(v4(8, 8, 8, 8)))
        assertFalse(isLanAddress(v4(172, 32, 0, 1)))
        assertFalse(isLanAddress(v6(0x2a, 0x01)))
    }
}
