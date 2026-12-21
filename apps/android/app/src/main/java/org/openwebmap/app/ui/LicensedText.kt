package org.openwebmap.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import org.openwebmap.app.core.text.LicensePart
import org.openwebmap.app.core.text.licenseParts

private val LINK = TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))

/**
 * An attribution line with each licence name in it linked to the licence's text, as CC BY and
 * Datenlizenz Deutschland ask (core/text/Licenses.kt; web: ui/LicensedText.tsx). Opened in the
 * browser on a tap. When supplied, href links the rest of the line to the source.
 */
@Composable
internal fun licensed(text: String, href: String? = null): AnnotatedString {
    val context = LocalContext.current
    return remember(text, href, context) {
        buildAnnotatedString {
            fun link(label: String, url: String) {
                withLink(LinkAnnotation.Url(url, LINK) { openPage(context, url) }) { append(label) }
            }
            for (part in licenseParts(text)) when (part) {
                is LicensePart.Plain -> if (href == null) append(part.text) else link(part.text, href)
                is LicensePart.Licence -> link(part.text, part.url)
            }
        }
    }
}
