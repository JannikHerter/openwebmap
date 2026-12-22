package org.openwebmap.app.uitest

import androidx.compose.ui.platform.ViewRootForTest
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadow.api.Shadow
import org.robolectric.util.ReflectionHelpers

/**
 * Lets a dialog with a text field come to rest. Compose lays out what changed late in a frame when
 * the frame is drawn, but Robolectric draws no dialogs. Compose's test rule then asks Android for
 * the whole layout again, and Android measures a dialog twice (narrow, then wide): the field's
 * scrolling range changes with each, so something is always left to lay out. Here what is left is
 * laid out first, as drawing would.
 */
@Implements(className = "androidx.compose.ui.test.RobolectricIdlingStrategy", isInAndroidSdk = false)
class ShadowIdling {
    @RealObject
    private lateinit var strategy: Any

    @Implementation
    fun requestLayoutIfNeeded(): Boolean {
        val registry = ReflectionHelpers.getField<Any>(strategy, "composeRootRegistry")
        for (root in ReflectionHelpers.callInstanceMethod<Set<ViewRootForTest>>(registry, "getRegisteredComposeRoots")) {
            if (root.hasPendingMeasureOrLayout && root.view.isLaidOut && !root.view.isLayoutRequested) root.measureAndLayoutForTest()
        }
        return Shadow.directlyOn(strategy, "androidx.compose.ui.test.RobolectricIdlingStrategy", "requestLayoutIfNeeded")
    }
}
