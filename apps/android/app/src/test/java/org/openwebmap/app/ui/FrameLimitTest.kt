package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameLimitTest {
    @Test
    fun `every second refresh of a fast screen while the map follows a drive`() {
        // (Android reports a Galaxy A52s as 120.00001 Hz)
        assertEquals(60, followingFrameLimit(120.00001f, following = true, touched = false, sparing = true))
        assertEquals(72, followingFrameLimit(144f, following = true, touched = false, sparing = true))
    }

    @Test
    fun `no limit for the user's own moves`() {
        assertNull(followingFrameLimit(120f, following = true, touched = true, sparing = true))
        assertNull(followingFrameLimit(120f, following = false, touched = false, sparing = true))
    }

    @Test
    fun `slower screens keep their rate`() {
        assertNull(followingFrameLimit(60f, following = true, touched = false, sparing = true))
        // half of it would be 45
        assertNull(followingFrameLimit(90f, following = true, touched = false, sparing = true))
    }

    @Test
    fun `a cool phone without battery saver gets every frame`() {
        assertNull(followingFrameLimit(120f, following = true, touched = false, sparing = false))
        val phone = Sparing()
        phone.thermal(WARM_STATUS - 1, 0)
        assertFalse(phone.on(0))
        assertEquals(0L, phone.waitMs(0))
    }

    @Test
    fun `battery saver counts at once, on and off`() {
        val phone = Sparing()
        phone.saver = true
        assertTrue(phone.on(0))
        phone.saver = false
        assertFalse(phone.on(1))
    }

    @Test
    fun `a warm phone counts as warm until it has been cool for a while`() {
        val phone = Sparing()
        phone.thermal(WARM_STATUS, 0)
        assertTrue(phone.on(0))
        assertNull(phone.waitMs(COOL_DOWN_MS * 5))
        val cool = COOL_DOWN_MS * 5
        phone.thermal(WARM_STATUS - 1, cool)
        assertTrue(phone.on(cool + COOL_DOWN_MS - 1))
        assertEquals(1L, phone.waitMs(cool + COOL_DOWN_MS - 1))
        assertFalse(phone.on(cool + COOL_DOWN_MS))
        // over for good, not only at that moment
        assertFalse(phone.on(cool + 1))
    }

    @Test
    fun `warm again before that starts the wait anew`() {
        val phone = Sparing()
        phone.thermal(WARM_STATUS + 1, 0)
        phone.thermal(WARM_STATUS - 1, 1000)
        phone.thermal(WARM_STATUS, 2000)
        assertNull(phone.waitMs(COOL_DOWN_MS * 2))
        phone.thermal(WARM_STATUS - 1, 3000)
        // (a second report of the same doesn't)
        phone.thermal(WARM_STATUS - 1, 4000)
        assertTrue(phone.on(3000 + COOL_DOWN_MS - 1))
        assertFalse(phone.on(3000 + COOL_DOWN_MS))
    }
}
