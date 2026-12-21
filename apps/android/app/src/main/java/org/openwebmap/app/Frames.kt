package org.openwebmap.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.android.awaitFrame
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Waits until what was just put into the UI state is on the screen: work that isn't needed for it
 * would take the CPU from drawing it, which a slow phone shows. The first frame may start before
 * the state is collected, the second composes and draws it, the third starts after that. Not
 * longer than a second, should no frames come (the screen is off).
 */
internal suspend fun awaitDrawn() = withContext(Dispatchers.Main) {
    withTimeoutOrNull(1_000) { repeat(3) { awaitFrame() } }
    Unit
}
