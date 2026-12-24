package org.openwebmap.app

import android.content.ComponentName
import android.inputmethodservice.InputMethodService
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.rules.TestRule
import org.junit.runner.Description
import org.junit.runners.model.Statement

/**
 * The UI tests' keyboard: it never opens.
 *
 * A real one (Gboard on CI's emulators) is another app. It opens and closes in its own time,
 * seconds late on an emulator that draws in software, and the app's window shrinks and grows with
 * it. Compose's idle check doesn't wait for that, so a tap aimed at one control landed on another
 * or on the keyboard's own window (#351, #377, #404, the fuel report and the closure tests). With
 * this keyboard selected the text fields still take what the tests type (through their
 * semantics, as `performTextInput` does anyway), and nothing moves under a tap.
 *
 * Tests of how the app treats a keyboard ask for the device's own with [RealKeyboard].
 */
class NoKeyboard : InputMethodService() {
    override fun onEvaluateInputViewShown() = false

    override fun onShowInputRequested(flags: Int, configChange: Boolean) = false

    override fun onEvaluateFullscreenMode() = false
}

/** The test is about the keyboard: it runs with the device's own, not [NoKeyboard]. */
@Target(AnnotationTarget.FUNCTION)
annotation class RealKeyboard(val reason: String)

/**
 * Selects [NoKeyboard] for each test, or the device's keyboard for a test marked [RealKeyboard],
 * and gives the device its keyboard back afterwards. (If the test process dies in between, Android
 * picks another keyboard when Gradle uninstalls the test APK after the run: on a phone with more
 * than one, select yours again by hand.)
 */
class KeyboardRule : TestRule {
    override fun apply(base: Statement, description: Description): Statement = object : Statement() {
        override fun evaluate() {
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val ours = ComponentName(instrumentation.context, NoKeyboard::class.java).flattenToShortString()
            val before = selected()
            // the device's keyboard: the selected one, unless a run that died left ours selected
            val device = before.takeIf { it != ours && it.isNotEmpty() && it != "null" }
                ?: shell("ime list -s").lines().map(String::trim).firstOrNull { it.isNotEmpty() && it != ours }
            if (description.getAnnotation(RealKeyboard::class.java) != null) {
                checkNotNull(device) { "no keyboard on the device to test with" }
                if (before != device) select(device)
            } else {
                waitUntilListed(ours)
                shell("ime enable $ours")
                select(ours)
            }
            try {
                base.evaluate()
            } finally {
                try {
                    if (device != null && selected() != device) select(device)
                } finally {
                    shell("ime disable $ours")
                }
            }
        }
    }

    private fun selected() = shell("settings get secure default_input_method").trim()

    /**
     * Android learns of a new keyboard from a broadcast, up to seconds after the test APK's install.
     * Until then `ime enable` and `ime set` refuse it, on stderr only, which [shell] doesn't return.
     */
    private fun waitUntilListed(id: String) {
        val giveUp = SystemClock.uptimeMillis() + 30_000
        while (shell("ime list -a -s").lines().none { it.trim() == id }) {
            check(SystemClock.uptimeMillis() < giveUp) { "Android doesn't list the keyboard $id after 30 s" }
            Thread.sleep(100)
        }
    }

    private fun select(id: String) {
        val said = shell("ime set $id")
        check(selected() == id) { "keyboard $id not selected: $said" }
    }

    private fun shell(command: String): String {
        val output = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        return ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes().decodeToString() }
    }
}
