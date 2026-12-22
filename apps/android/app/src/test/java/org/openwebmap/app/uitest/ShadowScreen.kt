package org.openwebmap.app.uitest

import android.graphics.HardwareRenderer
import org.robolectric.annotation.ClassName
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.Resetter
import org.robolectric.shadows.ShadowNativeHardwareRenderer
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

/**
 * A screen that draws only when somebody looks. The app's frames are composed, laid out and
 * recorded, but not turned into pixels, which took half of the tests' time. `captureToImage`
 * switches drawing on (Android's own switch, which Robolectric leaves out): then the windows' last
 * frames are drawn.
 */
@Implements(value = HardwareRenderer::class, isInAndroidSdk = false, callNativeMethodsByDefault = true)
class ShadowScreen : ShadowNativeHardwareRenderer() {
    @Implementation
    fun syncAndDrawFrame(@ClassName("android.graphics.FrameInfo") frame: Any): Int {
        if (drawing) return draw(frame)
        waiting[this] = frame
        // the frame is through
        return 0
    }

    private fun draw(frame: Any): Int = ReflectionHelpers.callInstanceMethod(
        ShadowNativeHardwareRenderer::class.java,
        this,
        "syncAndDrawFrame",
        ClassParameter.from(frame.javaClass, frame),
    )

    companion object {
        private var drawing = false
        private val waiting = LinkedHashMap<ShadowScreen, Any>()

        @JvmStatic
        @Implementation
        fun isDrawingEnabled(): Boolean = drawing

        @JvmStatic
        @Implementation
        fun setDrawingEnabled(enabled: Boolean) {
            drawing = enabled
            if (!enabled) return
            for ((screen, frame) in waiting) screen.draw(frame)
            waiting.clear()
        }

        @JvmStatic
        @Resetter
        fun reset() {
            drawing = false
            waiting.clear()
        }
    }
}
