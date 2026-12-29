package org.openwebmap.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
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
    fun aHalfOpenSheetGrowsAfterAnAccessibilityScroll() {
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

        // Dismissing the keyboard lets the whole form fit, so the inner scroll returns to the top.
        compose.runOnIdle { window.value = 320.dp }
        send.assertIsDisplayed()
    }

    @Test
    fun aFingerDragRaisesTheSheetGraduallyBeforeScrollingTheList() {
        compose.setContent {
            BottomSheet(collapsed = false, onCollapsed = {}, windowHeight = 400.dp, topInset = 0.dp) {
                Spacer(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).height(400.dp))
            }
        }

        val panel = compose.onNodeWithTag("panel")
        val initial = panel.fetchSemanticsNode().size.height
        val list = compose.onNode(hasScrollAction())
        list.performTouchInput {
            down(center)
            moveBy(Offset(0f, -50.dp.toPx()))
        }
        // While the finger is down, the sheet grew by at most the drag distance.
        val growth = panel.fetchSemanticsNode().size.height - initial
        // Release with one last small move, slowly enough to settle back at halfway.
        list.performTouchInput {
            moveBy(Offset(0f, -4.dp.toPx()), delayMillis = 150)
            up()
        }
        assertTrue(growth > 0 && growth <= with(compose.density) { 50.dp.roundToPx() })
        assertEquals(initial, panel.fetchSemanticsNode().size.height)
    }
}
