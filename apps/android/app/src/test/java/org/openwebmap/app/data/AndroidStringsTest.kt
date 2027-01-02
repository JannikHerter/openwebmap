package org.openwebmap.app.data

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.distanceReading
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "en-rUS")
class AndroidStringsTest {
    @Test
    fun `navigation speaks one kilometre or mile in the singular and a fraction in the plural`() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val strings = AndroidStrings(context, Settings(context))
        assertEquals("1 kilometre", strings.spokenDistance(distanceReading(1000.0, DistanceUnits.KILOMETRES)))
        assertEquals("1.4 kilometres", strings.spokenDistance(distanceReading(1400.0, DistanceUnits.KILOMETRES)))
        assertEquals("1 mile", strings.spokenDistance(distanceReading(1609.344, DistanceUnits.MILES)))
    }
}
