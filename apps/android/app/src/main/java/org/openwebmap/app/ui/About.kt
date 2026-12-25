package org.openwebmap.app.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringArrayResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.BuildConfig
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.servedMapDate
import java.time.LocalDate
import java.time.Year
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private const val REPOSITORY = "https://github.com/JannikHerter/openwebmap"

/** Names every publisher of the aerial photos with the licence (the legal notice doesn't). */
internal const val IMAGERY_SOURCES = "$REPOSITORY/blob/main/docs/data-sources/imagery.md"

@Composable
internal fun About() {
    Title(stringResource(R.string.about))
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("OpenWebMap ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodyLarge)
        val mapDate by servedMapDate.collectAsStateWithLifecycle()
        mapDate?.let { Text(stringResource(R.string.mapDataFrom, dayText(it))) }
        ProvideTextStyle(MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)) {
            Text(stringResource(R.string.aboutLicence))
            AboutLink(R.string.aboutSource, REPOSITORY)
            Topic(R.string.aboutPrivacyTitle)
            Text(stringResource(R.string.aboutPrivacy))
            MapCredits(satellite = true)
            Topic(R.string.aboutAddressesTitle)
            Text(stringResource(R.string.aboutAddressesIntro))
            Credits(stringArrayResource(R.array.aboutAddresses))
            if (BuildConfig.DEFAULT_SERVER_URL.isNotEmpty()) Text(stringResource(R.string.aboutAddressLicences))
        }
    }
}

/** "23 December 2026" in the app's language. */
@Composable
internal fun dayText(day: LocalDate): String =
    day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(Locale.forLanguageTag(stringResource(R.string.languageCode))))

/** Settings lists all the sources. The map dialog includes imagery only when it is on. */
@Composable
internal fun MapCredits(satellite: Boolean) {
    Topic(R.string.aboutMapTitle)
    Credits(stringArrayResource(R.array.aboutData))
    // the heights' publishers are too many for here: the page names them all
    Topic(R.string.aboutTerrainTitle)
    Credits(arrayOf(stringResource(R.string.aboutTerrainMerged), stringResource(R.string.aboutTerrainCopernicus)))
    Text(stringResource(R.string.aboutTerrainLiability))
    AboutLink(R.string.aboutTerrainSources, "$REPOSITORY/blob/main/docs/data-sources/terrain.md#sources-and-licences")
    // the places OSM lacks (docs/data-sources/overture-places.md)
    Topic(R.string.aboutOvertureTitle)
    Text(licensed(stringResource(R.string.aboutOvertureIntro)))
    Credits(stringArrayResource(R.array.aboutOvertureSources))
    // Foursquare's Apache-2.0 asks for its NOTICE with the data
    AboutLink(R.string.aboutOvertureNotice, "$REPOSITORY/blob/main/apps/web/public/foursquare-places-notice.txt")
    // the church names OSM lacks (docs/data-sources/worship-names.md)
    Topic(R.string.aboutChurchesTitle)
    Text(licensed(stringResource(R.string.aboutChurchesIntro)))
    Credits(stringArrayResource(R.array.aboutChurchSources))
    if (satellite) {
        Topic(R.string.aboutImageryTitle)
        Credits(arrayOf(stringResource(R.string.attrAerial), stringResource(R.string.attrImagery, Year.now().value)))
        AboutLink(R.string.attrImagerySources, IMAGERY_SOURCES)
    }
    Topic(R.string.layerTraffic)
    Text(stringResource(R.string.aboutTraffic))
    Credits(stringArrayResource(R.array.aboutTrafficSources))
}

@Composable
private fun Topic(@StringRes title: Int) {
    Text(
        stringResource(title),
        Modifier.padding(top = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurface,
    )
}

@Composable
private fun Credits(items: Array<String>) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (item in items) {
            Row {
                Text("•", Modifier.padding(end = 8.dp))
                Text(licensed(item))
            }
        }
    }
}

@Composable
private fun AboutLink(@StringRes label: Int, url: String) {
    val context = LocalContext.current
    val text = stringResource(label)
    val style = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary, textDecoration = TextDecoration.Underline))
    Text(buildAnnotatedString {
        withLink(LinkAnnotation.Url(url, style) { openPage(context, url) }) { append(text) }
    })
}
