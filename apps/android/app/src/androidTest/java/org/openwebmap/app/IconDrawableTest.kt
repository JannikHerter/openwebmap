package org.openwebmap.app

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class IconDrawableTest {
    // Android Auto gets resource IDs. Android's vector parser is stricter than Compose's.
    @Test
    fun androidCanLoadEveryIcon() {
        val app = ApplicationProvider.getApplicationContext<OwmApp>()
        val icons = R.drawable::class.java.fields.filter { it.name.startsWith("ic_") }.map { it.getInt(null) }
        assertTrue(R.drawable.ic_directions in icons)
        for (id in icons) assertNotNull(app.getDrawable(id))
    }
}
