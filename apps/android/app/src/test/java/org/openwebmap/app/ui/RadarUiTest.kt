package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.RadarFrame
import org.openwebmap.app.core.api.RadarFrames

class RadarUiTest {
    private val frames = RadarFrames(
        frames = listOf(RadarFrame("1900"), RadarFrame("1915"), RadarFrame("1930", forecast = true)),
        now = "1915",
        bounds = listOf(1.0, 2.0, 3.0, 4.0),
    )

    @Test
    fun `shows the latest measured frame until one is picked, and the newest when the picked one is gone`() {
        assertNull(RadarUi().frame)
        assertEquals("1915", RadarUi(frames).frame?.id)
        assertEquals("1930", RadarUi(frames, selected = "1930").frame?.id)
        // a refresh dropped the frame picked an hour ago: now again
        assertEquals("1915", RadarUi(frames, selected = "1700").frame?.id)
    }
}
