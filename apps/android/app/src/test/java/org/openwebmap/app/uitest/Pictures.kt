package org.openwebmap.app.uitest

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.captureToImage
import java.io.File

/** Pictures to look at after the tests; CI uploads them (docs/android.md#where-a-ui-test-runs). */
val PICTURES = File("build/outputs/ui-screens")

/** Keeps a picture of the node under [path] in [PICTURES], e.g. "AboutTest/about-de-0". */
fun SemanticsNodeInteraction.keepPicture(path: String) {
    val file = File(PICTURES, "$path.png")
    file.parentFile!!.mkdirs()
    file.outputStream().use { captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
}
