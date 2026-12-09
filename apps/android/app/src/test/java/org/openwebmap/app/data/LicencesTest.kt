package org.openwebmap.app.data

import androidx.test.core.app.ApplicationProvider
import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.R
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class LicencesTest {
    @Test
    fun `libraries are grouped by licence, each licence's text once`() {
        val groups = parseLicences(
            """
            {"libraries": [
              {"uniqueId": "a:b", "name": "Zeta", "artifactVersion": "1.0", "organization": {"name": "Org"}, "licenses": ["MIT"], "extra": 1},
              {"uniqueId": "c:d", "name": "Alpha", "artifactVersion": "2.0", "developers": [{"name": "Ann"}, {"name": "Bo"}], "licenses": ["MIT"]},
              {"uniqueId": "e:f", "artifactVersion": "3.0", "licenses": ["Apache-2.0", "MIT"]}
            ],
            "licenses": {
              "MIT": {"name": "MIT License", "content": "Permission is hereby granted"},
              "Apache-2.0": {"name": "Apache License 2.0", "content": "Apache License"}
            }}
            """,
        )
        assertEquals(listOf("MIT", "Apache-2.0"), groups.map { it.id })
        val mit = groups.first()
        assertEquals("Permission is hereby granted", mit.text)
        assertEquals(listOf("Alpha", "e:f", "Zeta"), mit.libraries.map { it.name })
        assertEquals(listOf("Ann, Bo", null, "Org"), mit.libraries.map { it.by })
    }

    /** What the APK ships: every library under a licence whose text is in it (app/aboutlibraries). */
    @Test
    fun `the app's libraries all come with their licence text`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val text = context.resources.openRawResource(R.raw.aboutlibraries).bufferedReader().use { it.readText() }
        val groups = parseLicences(text)
        val libraries = groups.flatMap { g -> g.libraries.map { it.id } }
        // none left out for want of a licence
        assertEquals(Regex("\"uniqueId\"").findAll(text).count(), libraries.toSet().size)
        assertTrue(libraries.toString(), "org.maplibre.gl:android-sdk" in libraries)
        assertTrue(libraries.toString(), "com.squareup.okhttp3:okhttp" in libraries)
        for (group in groups) assertTrue("no text for ${group.id}", group.text.length > 500)
    }
}
