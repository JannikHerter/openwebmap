package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FrameLimitTest {
    @Test
    fun `every second refresh of a fast screen while the map follows a drive`() {
        // (Android reports a Galaxy A52s as 120.00001 Hz)
        assertEquals(60, followingFrameLimit(120.00001f, following = true, touched = false))
        assertEquals(72, followingFrameLimit(144f, following = true, touched = false))
    }

    @Test
    fun `no limit for the user's own moves`() {
        assertNull(followingFrameLimit(120f, following = true, touched = true))
        assertNull(followingFrameLimit(120f, following = false, touched = false))
    }

    @Test
    fun `slower screens keep their rate`() {
        assertNull(followingFrameLimit(60f, following = true, touched = false))
        // half of it would be 45
        assertNull(followingFrameLimit(90f, following = true, touched = false))
    }
}
