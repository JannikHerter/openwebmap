package org.openwebmap.app.data

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The map's offer of a region (#136): shown once, it stays away in the next run of the app. */
@RunWith(RobolectricTestRunner::class)
class OfflineOffersShownTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    @After
    fun clear() {
        context.getSharedPreferences("device", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun `the regions offered are kept in the phone's settings, each once`() {
        val run1 = Settings(context)
        assertEquals(emptySet<String>(), run1.offlineOffersShown())
        run1.offlineOfferShown("de-bw")
        run1.offlineOfferShown("de-bw")
        run1.offlineOfferShown("nl")
        // a new Settings reads them from the preferences (in this process: their cache; the
        // file on the phone after a restart was checked by hand on an emulator)
        assertEquals(setOf("de-bw", "nl"), Settings(context).offlineOffersShown())
    }
}
