package org.openwebmap.app.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalPointerSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput

/** A finger on a chart reads it off: where it is (and the chart's width), until it lifts. */
internal fun Modifier.chartTouch(key1: Any?, key2: Any?, onMove: (Float, Int) -> Unit, onEnd: () -> Unit): Modifier =
    pointerInput(key1, key2) {
        // Keep the press and drag together so cancelling the press can't erase the
        // first sideways move. A vertical scroll cancels the wait for that move.
        awaitEachGesture {
            val down = awaitFirstDown()
            down.consume()
            onMove(down.position.x, size.width)
            try {
                val start = awaitHorizontalPointerSlopOrCancellation(down.id, down.type) { change, _ ->
                    change.consume()
                } ?: return@awaitEachGesture
                onMove(start.position.x, size.width)
                horizontalDrag(start.id) { change ->
                    change.consume()
                    onMove(change.position.x, size.width)
                }
            } finally {
                onEnd()
            }
        }
    }
