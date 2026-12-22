package org.openwebmap.app

import android.graphics.Bitmap
import android.text.format.DateFormat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.ParkingSite
import org.openwebmap.app.core.api.ParkingTypical
import org.openwebmap.app.core.api.OccupancyLevel
import org.openwebmap.app.core.api.OccupancyReading
import org.openwebmap.app.core.api.VenueOccupancy
import org.openwebmap.app.core.api.WeeklyOccupancy
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.ParkingInfo
import org.openwebmap.app.ui.VenueBusyness
import java.io.File
import java.time.Instant
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil

/** A car park's usual chart on a narrow phone: a whole day's hour labels stay readable. */
@RunWith(AndroidJUnit4::class)
class UsualOccupancyTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun venueChartComparesSensorCountsWithoutConvertingToPercent() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val reading = OccupancyReading("2026-12-20T09:32:28.512Z", "2026-12-20T10:02:28.512Z", 88, OccupancyLevel(2, 4))
        // Test data: some hours unknown, others above 100. Sunday at 10:32 in Zürich.
        val sunday = listOf(20, 42, 75, 96, 142, 128, null, 65, 50, 93, 88, 52, 43, 61, 58, 15)
        val week = List(7) { day -> List(24) { h -> if (day == 6) sunday.getOrNull(h - 6) else null } }
        val chart = WeeklyOccupancy("city:1", week, "2026-12-06")
        val venue = VenueOccupancy("City of Testing (CC0)", "Europe/Zurich", reading, chart)
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                Surface { VenueBusyness(venue, Instant.parse(reading.updated).toEpochMilli()) }
            }
        }
        compose.onNodeWithText("${context.getString(R.string.venueLevel, 2, 4)} · ${context.getString(R.string.venueCount, "88")}").assertExists()
        compose.onNodeWithText("City of Testing (CC0)", substring = true).assertExists()
        compose.onNodeWithTag("usualOccupancy").assertExists()
        compose.onNodeWithText(context.getString(R.string.parkingNowUsual, "88", "142")).assertExists()
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        val image = compose.onNodeWithTag("venueBusyness").captureToImage().asAndroidBitmap()
        File(dir).mkdirs()
        File(dir, "venue-occupancy-test.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun hourLabelsOfAWholeDayAreNotCutOff() {
        val site = ParkingSite(id = "rdw:1", name = "P1", lngLat = listOf(5.0, 52.0), capacity = 200, free = 80, source = "rdw")
        // known for every hour of the day: 24 bars, ~12 dp each on a 360 dp phone
        val typical = ParkingTypical(id = "rdw:1", week = List(7) { List(24) { 40 } }, since = "2026-11-20")
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                Box(Modifier.width(360.dp)) { ParkingInfo(site, System.currentTimeMillis(), typical) }
            }
        }
        val locale = Locale.getDefault()
        val format = DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "j"), locale)
        for (h in listOf(0, 6, 12, 18)) {
            val label = format.format(LocalTime.of(h, 0))
            val node = compose.onNodeWithText(label).fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            // as wide as its text (hasVisualOverflow can't tell: this layout is redone with the
            // label's unbounded width), not cut to its bar's
            val layout = layouts.single()
            val textWidth = ceil(layout.multiParagraph.intrinsics.maxIntrinsicWidth).toInt()
            assertTrue("hour label \"$label\" cut off: ${layout.size.width} of $textWidth px", layout.size.width >= textWidth)
        }
    }
}
