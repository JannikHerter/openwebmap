package org.openwebmap.app

import android.graphics.Bitmap
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.place.mealPrice
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.MealPriceLabel
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.PlaceRow
import java.io.File
import java.time.LocalDate

@RunWith(AndroidJUnit4::class)
class MealPriceLabelTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun estimateOpensThePlaceAndOnlyTheCardLinksOut() {
        val place = Place(
            "N7232228596", "Tante Giulia", LngLat(9.9359057, 51.5345874), "Theaterstraße 25, Göttingen",
            category = "amenity=restaurant", osmType = "node", osmId = 7232228596,
        )
        val price = requireNotNull(mealPrice(place, LocalDate.parse("2026-12-20")))
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList("en"))) {
                OwmTheme(ThemeChoice.LIGHT) {
                    Surface(Modifier.width(320.dp).testTag("mealPrices")) {
                        var opened by remember { mutableStateOf(false) }
                        if (opened) {
                            MealPriceLabel(price, onCard = true)
                        } else {
                            PlaceRow(place, R.drawable.ic_food, onClick = { opened = true }, trailing = "150 m") {
                                MealPriceLabel(price)
                            }
                        }
                    }
                }
            }
        }
        val estimate = compose.onNodeWithText("Meal for one ≈ €20–30")
        estimate.assertIsDisplayed()
        compose.onNodeWithText("Wikivoyage 2026").assertIsDisplayed()
        saveLabel("row")
        estimate.performClick()
        estimate.assertIsDisplayed()
        val credit = compose.onNodeWithText("Wikivoyage 2026 · CC BY-SA 4.0", useUnmergedTree = true)
            .fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(
            listOf(price.sourceUrl, "https://creativecommons.org/licenses/by-sa/4.0/"),
            credit.getLinkAnnotations(0, credit.length).map { (it.item as LinkAnnotation.Url).url },
        )
        saveLabel("card")
    }

    private fun saveLabel(name: String) {
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { dir ->
            File(dir).mkdirs()
            val image = compose.onNodeWithTag("mealPrices").captureToImage().asAndroidBitmap()
            File(dir, "meal-price-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
