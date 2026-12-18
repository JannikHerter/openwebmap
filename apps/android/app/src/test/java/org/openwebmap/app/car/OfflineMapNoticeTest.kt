package org.openwebmap.app.car

import android.graphics.Rect
import android.view.View
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.cellAt
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "de-mdpi")
class OfflineMapNoticeTest {
    @Test
    fun `the camera leaves and returns to the same download, including during guidance`() {
        val map = FrameLayout(ApplicationProvider.getApplicationContext())
        val notice = OfflineMapNotice(map)
        val message = map.context.getString(R.string.carNoOfflineMap)
        val here = LngLat(9.055, 48.52)
        val away = LngLat(9.9937, 48.3984)
        notice.setRegion(OfflineRegion("tue", "Tübingen", listOf(8.95, 48.45, 9.15, 48.6)), message)
        notice.place(800, 480, Rect(300, 0, 720, 410))
        notice.onCamera(away, 15.0)
        val label = ArrayList<View>().also { map.findViewsWithText(it, message, View.FIND_VIEWS_WITH_TEXT) }.single()
        assertEquals(View.VISIBLE, label.visibility)
        // The route overview, then guidance and back to browsing after ending the trip.
        notice.onCamera(away, 6.0)
        assertEquals(View.GONE, label.visibility)
        notice.onCamera(away, 17.0)
        assertEquals(View.VISIBLE, label.visibility)
        map.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(480, View.MeasureSpec.EXACTLY))
        map.layout(0, 0, 800, 480)
        assertTrue(label.left >= 300 && label.right <= 720 && label.top > 300 && label.bottom < 410)
        notice.onCamera(away, 15.0)
        assertEquals(View.VISIBLE, label.visibility)
        notice.onCamera(here, 15.0)
        assertEquals(View.GONE, label.visibility)
        // Switching offline mode off must clear it without waiting for another camera move.
        notice.onCamera(away, 15.0)
        notice.setRegion(null, message)
        assertEquals(View.GONE, label.visibility)
    }

    @Test
    fun `an area around a route has streets only in its cells, not in all of its box`() {
        val map = FrameLayout(ApplicationProvider.getApplicationContext())
        val notice = OfflineMapNotice(map)
        val message = map.context.getString(R.string.carNoOfflineMap)
        // a diagonal route: its two cells' box also holds two cells without a map
        val onRoute = LngLat(9.1, 48.1)
        val gap = LngLat(9.1, 48.4)
        val area = OfflineRegion("area-1", bbox = listOf(9.0, 48.0, 9.5, 48.5), cells = listOf(cellAt(onRoute), cellAt(LngLat(9.4, 48.4))).sorted())
        notice.setRegion(area, message)
        // (the label is found only while it shows)
        notice.onCamera(gap, 15.0)
        val label = ArrayList<View>().also { map.findViewsWithText(it, message, View.FIND_VIEWS_WITH_TEXT) }.single()
        assertEquals(View.VISIBLE, label.visibility)
        notice.onCamera(onRoute, 15.0)
        assertEquals(View.GONE, label.visibility)
    }
}
