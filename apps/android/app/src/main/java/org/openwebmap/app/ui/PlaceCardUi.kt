package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.api.MENU_LINK_MAX
import org.openwebmap.app.core.api.NOTE_MAX
import org.openwebmap.app.core.api.NOTE_MIN
import org.openwebmap.app.core.api.NoteResult
import org.openwebmap.app.core.api.parseMenuLink
import org.openwebmap.app.core.api.PlaceReview
import org.openwebmap.app.core.api.ReviewsResponse
import org.openwebmap.app.core.api.ratingToStars
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.cuisineLabel
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.placeAttributes
import java.text.NumberFormat
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/*
 * The parts of the web app's place card that the phone's card lacked: what kind of place it is
 * and what it offers (place/osmLabels.ts), open reviews (PlaceReviews.tsx), "report a problem"
 * (ui/ReportDialog.tsx) and the links to OpenStreetMap (PlaceCard's footer).
 */

/** Web: PlaceCard's `editUrl`. A place without an OSM object gets a note instead. */
fun editUrl(place: Place): String =
    if (place.osmType != null && place.osmId != null) {
        "https://www.openstreetmap.org/edit?${place.osmType}=${place.osmId}"
    } else {
        "https://www.openstreetmap.org/note/new#map=19/${place.lngLat.lat}/${place.lngLat.lon}"
    }

/** Web: PlaceCard's `osmUrl`. */
fun osmUrl(place: Place): String =
    if (place.osmType != null && place.osmId != null) {
        "https://www.openstreetmap.org/${place.osmType}/${place.osmId}"
    } else {
        val (lon, lat) = place.lngLat.lon to place.lngLat.lat
        "https://www.openstreetmap.org/?mlat=$lat&mlon=$lon#map=19/$lat/$lon"
    }

private val ATTRIBUTE_ICONS = mapOf(
    "leaf" to R.drawable.ic_leaf,
    "sun" to R.drawable.ic_sun,
    "bag" to R.drawable.ic_bag,
    "bike" to R.drawable.ic_bike,
    "calendar" to R.drawable.ic_calendar,
    "wifi" to R.drawable.ic_wifi,
    "card" to R.drawable.ic_card,
    "info" to R.drawable.ic_info,
    "wheelchair" to R.drawable.ic_accessibility,
)

/** "Restaurant · Italian", then the place's features as small labels (web: the card's subtitle and place-attributes). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlaceKind(place: Place, language: String) {
    if (place.isPin || place.isMyLocation) return
    val subtitle = remember(place.id, language) {
        listOfNotNull(kindLabel(place.category, language), cuisineLabel(place.tags["cuisine"], language)).joinToString(" · ")
    }
    val attributes = remember(place.id, language) { placeAttributes(place.tags, language) }
    if (subtitle.isNotEmpty()) {
        Text(
            subtitle,
            Modifier.padding(horizontal = 16.dp).testTag("placeKind"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    if (attributes.isEmpty()) return
    val features = stringResource(R.string.features)
    FlowRow(
        Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp).semantics { contentDescription = features }.testTag("placeAttributes"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        for (a in attributes) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ATTRIBUTE_ICONS[a.icon]?.let {
                    Icon(painterResource(it), null, Modifier.size(15.dp).padding(end = 2.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(a.label, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** "★★★★☆": 0 is one star, 100 is five (web: PlaceReviews' `stars`). */
fun starText(rating: Double): String {
    val full = ratingToStars(rating).roundToInt().coerceIn(1, 5)
    return "★".repeat(full) + "☆".repeat(5 - full)
}

@Composable
private fun starsLabel(n: Double, locale: Locale): String =
    if (n == 1.0) stringResource(R.string.reviewStar1) else stringResource(R.string.reviewStarsN, NumberFormat.getInstance(locale).format(n))

/** "Anna, Nov 2026" */
private fun reviewMeta(r: PlaceReview, locale: Locale): String {
    val date = r.date?.let { d ->
        runCatching { OffsetDateTime.parse(d).format(DateTimeFormatter.ofPattern("MMM yyyy", locale)) }.getOrNull()
    }
    return listOfNotNull(r.nickname?.takeIf { it.isNotBlank() }, date).joinToString(", ")
}

/** Open reviews of a place, and writing one (web: PlaceReviews). The texts are plain text. */
@Composable
fun PlaceReviewsSection(vm: AppViewModel, place: Place, data: ReviewsResponse) {
    val locale = LocalConfiguration.current.locales[0]
    var writing by rememberSaveable(place.id) { mutableStateOf(false) }
    var published by rememberSaveable(place.id) { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().testTag("placeReviews")) {
        if (data.count > 0) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.reviews), style = MaterialTheme.typography.titleSmall)
                data.average?.let { avg ->
                    val label = stringResource(R.string.reviewAverage, NumberFormat.getInstance(locale).format((ratingToStars(avg) * 10).roundToInt() / 10.0))
                    Text(
                        " ${starText(avg)}",
                        Modifier.semantics { contentDescription = label },
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
                Text(" · ${data.count}", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (data.reviews.isEmpty()) {
                Text(stringResource(R.string.noReviews), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            for (r in data.reviews.take(3)) {
                Column(Modifier.padding(top = 6.dp)) {
                    r.rating?.let { rating ->
                        val label = starsLabel((ratingToStars(rating.toDouble()) * 10).roundToInt() / 10.0, locale)
                        Text(starText(rating.toDouble()), Modifier.semantics { contentDescription = label }, color = MaterialTheme.colorScheme.tertiary)
                    }
                    r.opinion?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                    reviewMeta(r, locale).takeIf { it.isNotEmpty() }?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        when {
            writing -> ReviewForm(vm, place, onCancel = { writing = false }, onPublished = {
                writing = false
                published = true
            })
            published -> Text(stringResource(R.string.reviewThanks), Modifier.padding(top = 8.dp).testTag("reviewThanks"))
            else -> Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { writing = true }, Modifier.testTag("writeReview")) {
                    Text(stringResource(if (data.count > 0) R.string.writeReview else R.string.writeFirstReview))
                }
                Text(
                    "${data.source} (${data.license})",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** Stars and a few words, signed on the phone and published openly (web: ReviewForm). */
@Composable
private fun ReviewForm(vm: AppViewModel, place: Place, onCancel: () -> Unit, onPublished: () -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val scope = rememberCoroutineScope()
    var stars by rememberSaveable(place.id) { mutableStateOf<Int?>(null) }
    var opinion by rememberSaveable(place.id) { mutableStateOf("") }
    var nickname by rememberSaveable { mutableStateOf(vm.reviewNickname) }
    // idle, sending, failed, empty
    var state by rememberSaveable(place.id) { mutableStateOf("idle") }
    Column(Modifier.padding(top = 8.dp).testTag("reviewForm")) {
        Text(stringResource(R.string.reviewRating), style = MaterialTheme.typography.labelLarge)
        Row {
            for (n in 1..5) {
                val label = starsLabel(n.toDouble(), locale)
                val on = stars != null && n <= stars!!
                Text(
                    "★",
                    Modifier
                        .selectable(selected = stars == n, role = Role.RadioButton) { stars = n }
                        .semantics { contentDescription = label }
                        .padding(6.dp)
                        .testTag("reviewStar$n"),
                    style = MaterialTheme.typography.headlineSmall,
                    color = if (on) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.outlineVariant,
                )
            }
        }
        OutlinedTextField(
            value = opinion,
            onValueChange = { opinion = it.take(500) },
            label = { Text(stringResource(R.string.reviewOpinion)) },
            minLines = 3,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().testTag("reviewOpinion"),
        )
        OutlinedTextField(
            value = nickname,
            onValueChange = { nickname = it.take(40) },
            label = { Text(stringResource(R.string.reviewNickname)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("reviewNickname"),
        )
        Text(
            stringResource(R.string.reviewPublic),
            Modifier.padding(top = 4.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (state == "failed" || state == "empty") {
            Text(
                stringResource(if (state == "failed") R.string.reviewFailed else R.string.reviewNeedsRating),
                Modifier.padding(top = 4.dp).testTag("reviewError"),
                color = MaterialTheme.colorScheme.error,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
            Button(
                onClick = {
                    if (stars == null && opinion.isBlank()) {
                        state = "empty"
                        return@Button
                    }
                    state = "sending"
                    vm.reviewNickname = nickname.trim()
                    scope.launch {
                        if (vm.publishReview(place, stars, opinion, nickname)) onPublished() else state = "failed"
                    }
                },
                enabled = state != "sending",
                modifier = Modifier.testTag("reviewPublish"),
            ) { Text(stringResource(R.string.reviewPublish)) }
            TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
        }
    }
}

/** Report a problem, edit in OSM, the object on OpenStreetMap (web: PlaceCard's footer). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlaceFooter(vm: AppViewModel, place: Place) {
    val context = LocalContext.current
    var reporting by rememberSaveable(place.id) { mutableStateOf(false) }
    // (wraps: "Diesen Ort auf OpenStreetMap verbessern" alone takes most of a phone's width)
    FlowRow(
        Modifier.padding(horizontal = 8.dp).fillMaxWidth().testTag("placeFooter"),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(onClick = { reporting = true }, Modifier.testTag("reportProblem")) {
            Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(16.dp))
            Text(stringResource(R.string.reportProblem), Modifier.padding(start = 4.dp))
        }
        if (place.osmType != null && place.osmId != null) {
            TextButton(onClick = { openPage(context, editUrl(place)) }, Modifier.testTag("editOsm")) {
                Icon(painterResource(R.drawable.ic_edit), null, Modifier.size(16.dp))
                Text(stringResource(R.string.editOsm), Modifier.padding(start = 4.dp))
            }
        }
        Text(
            "OpenStreetMap",
            Modifier.clickable(role = Role.Button) { openPage(context, osmUrl(place)) }.padding(8.dp),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (reporting) ReportDialog(vm, place.lngLat, place.name.takeIf { !place.isPin && !place.isMyLocation }) { reporting = false }
}

/**
 * "Report a problem": the text becomes a public, anonymous OpenStreetMap note at this spot,
 * which local mappers read and fix; sent through the places service (web: ReportDialog, ADR 0006).
 * With `menuFor` it asks only for the link to that place's menu, which a mapper then adds as
 * `website:menu`.
 */
@Composable
fun ReportDialog(vm: AppViewModel, at: LngLat, name: String?, menuFor: Place? = null, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<NoteResult?>(null) }
    val length = text.trim().length
    val valid = if (menuFor != null) parseMenuLink(text) != null else length >= NOTE_MIN
    LaunchedEffect(text) { if (result !is NoteResult.Sent) result = null }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(if (menuFor != null) R.string.menuAddTitle else R.string.reportProblem)) },
        text = {
            Column {
                name?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                when (val r = result) {
                    is NoteResult.Sent -> {
                        Text(stringResource(R.string.reportSent), Modifier.padding(top = 8.dp).testTag("reportSent"))
                        Text(
                            stringResource(R.string.reportView),
                            Modifier.padding(top = 8.dp).clickable(role = Role.Button) { openPage(context, r.url) },
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                    else -> {
                        if (menuFor != null) {
                            OutlinedTextField(
                                value = text,
                                onValueChange = { text = it.take(MENU_LINK_MAX) },
                                label = { Text(stringResource(R.string.menuAddLabel)) },
                                placeholder = { Text("https://") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("reportText"),
                            )
                        } else {
                            OutlinedTextField(
                                value = text,
                                onValueChange = { text = it.take(NOTE_MAX) },
                                label = { Text(stringResource(R.string.reportWhat)) },
                                placeholder = { Text(stringResource(R.string.reportPlaceholder)) },
                                minLines = 4,
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("reportText"),
                            )
                        }
                        Text(
                            stringResource(if (menuFor != null) R.string.menuAddHint else R.string.reportHint),
                            Modifier.padding(top = 6.dp),
                            style = MaterialTheme.typography.bodySmall,
                        )
                        if (length > 0 && !valid) {
                            Text(
                                stringResource(if (menuFor != null) R.string.menuAddInvalid else R.string.reportTooShort),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (r != null) {
                            Text(
                                stringResource(if (r is NoteResult.TooMany) R.string.reportTooMany else R.string.reportFailed),
                                Modifier.padding(top = 4.dp).testTag("reportError"),
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (result is NoteResult.Sent) {
                Button(onClick = onClose) { Text(stringResource(R.string.close)) }
            } else {
                val menuNote = stringResource(R.string.menuNote)
                Button(
                    onClick = {
                        sending = true
                        scope.launch {
                            result = if (menuFor != null) vm.reportMenu(menuFor, text, menuNote) else vm.reportProblem(at, name, text)
                            sending = false
                        }
                    },
                    enabled = !sending && valid,
                    modifier = Modifier.testTag("reportSend"),
                ) { Text(stringResource(if (sending) R.string.reportSending else R.string.reportSend)) }
            }
        },
        dismissButton = { if (result !is NoteResult.Sent) TextButton(onClick = onClose) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("reportDialog"),
    )
}
