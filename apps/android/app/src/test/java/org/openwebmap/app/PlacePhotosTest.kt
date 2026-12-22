package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.PlacePhoto
import org.openwebmap.app.ui.PlacePhotos

@RunWith(AndroidJUnit4::class)
class PlacePhotosTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun lastThumbnailAndItsCreditAppearWhenScrolledIntoView() {
        val requests = mutableSetOf<String>()
        val photos = List(6) { i ->
            PlacePhoto(url = "large$i", smallUrl = "small$i", author = "Author $i", kind = if (i == 5) "street" else "photo")
        }
        compose.setContent {
            Box(Modifier.width(320.dp)) {
                PlacePhotos(photos, "Köln") {
                    requests.add(it)
                    null
                }
            }
        }
        val strip = compose.onNodeWithTag("placePhotos")
        val height = strip.fetchSemanticsNode().size.height
        compose.runOnIdle {
            assertTrue("small0" in requests)
            assertFalse("small5" in requests)
        }
        strip.performScrollToIndex(5)
        compose.onNodeWithText("Author 5", substring = true, useUnmergedTree = true).assertExists()
        assertEquals(height, strip.fetchSemanticsNode().size.height)
        compose.runOnIdle {
            assertTrue("small5" in requests)
            assertTrue(requests.all { it.startsWith("small") })
        }
    }
}
