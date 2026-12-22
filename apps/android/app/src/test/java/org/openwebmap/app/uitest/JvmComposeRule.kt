package org.openwebmap.app.uitest

import android.os.Looper
import android.view.inspector.WindowInspector
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.lifecycle.ViewModelProvider
import org.junit.runner.Description
import org.junit.runners.model.Statement
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.TimeUnit

/**
 * A Compose rule for Robolectric, where the app's clock (`SystemClock`, every `delay` on the main
 * thread) stands still until a test moves it: waiting moves it, a frame at a time and as fast as
 * the computer can. Compose's own `waitUntil` moves only Compose's animations.
 */
class JvmComposeRule(private val rule: ComposeTestRule) : ComposeTestRule by rule {
    override fun apply(base: Statement, description: Description): Statement {
        val test = rule.apply(base, description)
        return object : Statement() {
            override fun evaluate() = try {
                test.evaluate()
            } finally {
                forgetApplication()
            }
        }
    }

    /**
     * androidx keeps the first application it makes a view model for, in a static field. Every test
     * has an application of its own: without this the second would get the first one's.
     */
    private fun forgetApplication() = ViewModelProvider.AndroidViewModelFactory::class.java.getDeclaredField("_instance").run {
        isAccessible = true
        set(null, null)
    }

    override fun waitUntil(timeoutMillis: Long, condition: () -> Boolean) = waitUntil("", timeoutMillis, condition)

    /**
     * The limit is of the app's time. Work on other threads (files, fonts) takes real time instead
     * and gets ten seconds of it. Past the limit the app's clock then all but stands still (about
     * 1.5 s more in all): something that comes with a later retry of the app's is too late.
     */
    override fun waitUntil(conditionDescription: String, timeoutMillis: Long, condition: () -> Boolean) {
        val start = System.nanoTime()
        var passed = 0L
        while (!condition()) {
            val realS = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start)
            if (passed > timeoutMillis && realS >= 10 || realS >= 60) {
                throw ComposeTimeoutException("Not within $timeoutMillis ms: $conditionDescription\n${screen()}")
            }
            if (mainClock.autoAdvance) mainClock.advanceTimeByFrame()
            shadowOf(Looper.getMainLooper()).idleFor(FRAME_MS, TimeUnit.MILLISECONDS)
            passed += FRAME_MS
            // (before the app has a window, Compose would wait seconds for one)
            if (WindowInspector.getGlobalWindowViews().isNotEmpty()) rule.waitForIdle()
            // other threads' turn
            Thread.sleep(if (passed > timeoutMillis) 100 else 1)
        }
    }

    /** What there was instead of what the test waited for: the tags and texts on the screen. */
    private fun screen() = buildString {
        for (root in rule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes()) {
            append("on screen:")
            val queue = ArrayDeque(listOf(root))
            while (queue.isNotEmpty()) {
                val node = queue.removeFirst()
                node.config.getOrNull(SemanticsProperties.TestTag)?.let { append(" #$it") }
                node.config.getOrNull(SemanticsProperties.Text)?.let { append(" \"${it.joinToString()}\"") }
                queue.addAll(0, node.children)
            }
            append('\n')
        }
    }

    private companion object {
        const val FRAME_MS = 16L
    }
}
