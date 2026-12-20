package org.openwebmap.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.ui.BottomSheet

@RunWith(AndroidJUnit4::class)
class SheetTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun aFullyOpenSheetGrowsAfterAnAccessibilityScroll() {
        checkResizeAfterScroll(opensFull = true)
    }

    @Test
    fun aSheetOpenedWithTheGripAfterAnAccessibilityScrollGrowsToo() {
        checkResizeAfterScroll(opensFull = false)
    }

    private fun checkResizeAfterScroll(opensFull: Boolean) {
        // A 180 dp window stops the sheet at 92 dp and at most 152 dp, below the 204 dp form.
        val window = mutableStateOf(180.dp)
        compose.setContent {
            BottomSheet(collapsed = false, onCollapsed = {}, windowHeight = window.value, topInset = 0.dp, opensFull = opensFull) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Spacer(Modifier.height(180.dp))
                    Text("Send")
                }
            }
        }

        // Scroll to the last row while the keyboard leaves only part of the window.
        val send = compose.onNodeWithText("Send")
        send.assertIsNotDisplayed()
        send.performScrollTo().assertIsDisplayed()
        if (!opensFull) {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            compose.onNodeWithContentDescription(context.getString(R.string.expandPanel)).performClick()
        }

        // Dismissing the keyboard lets the whole form fit, so the inner scroll returns to the top.
        compose.runOnIdle { window.value = 320.dp }
        send.assertIsDisplayed()
    }
}
