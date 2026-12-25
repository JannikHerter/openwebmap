package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import org.openwebmap.app.core.api.NOTE_LIMIT
import org.openwebmap.app.core.api.ReviewSummary
import org.openwebmap.app.core.api.hasHours
import org.openwebmap.app.core.api.hotelClass
import org.openwebmap.app.core.api.noteText
import org.openwebmap.app.core.api.osmRef
import org.openwebmap.app.core.api.starsOf
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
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
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.openwebmap.app.R
import org.openwebmap.app.core.api.NOTE_MAX
import org.openwebmap.app.core.api.NOTE_MIN
import org.openwebmap.app.core.api.NoteResult
import org.openwebmap.app.core.api.parseMenuLink
import org.openwebmap.app.core.api.MAX_NICKNAME
import org.openwebmap.app.core.api.MAX_OPINION
import org.openwebmap.app.core.api.OwnReview
import org.openwebmap.app.core.api.PlaceReview
import org.openwebmap.app.core.api.ReviewChange
import org.openwebmap.app.core.api.ReviewOriginal
import org.openwebmap.app.core.api.ReviewsResponse
import org.openwebmap.app.core.api.filledStars
import org.openwebmap.app.core.api.ratingToStars
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.normalizeQuery
import org.openwebmap.app.core.place.OVERTURE_ID
import org.openwebmap.app.core.place.VisitorAccess
import org.openwebmap.app.core.place.overtureCredit
import org.openwebmap.app.core.place.overtureSource
import org.openwebmap.app.core.place.visitorAccess
import org.openwebmap.app.core.text.HoursBlock
import org.openwebmap.app.core.text.HoursLabels
import org.openwebmap.app.core.text.cuisineLabel
import org.openwebmap.app.core.text.hoursNoteText
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.noteHours
import org.openwebmap.app.core.text.pickedHours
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

/** Web: addPhoto.ts. MapComplete themes by the place's main tag (a theme opens only what its layers match). */
private val MAPCOMPLETE_THEMES = listOf(
    Regex("^shop=(?!mall$)") to "shops",
    Regex("^amenity=(restaurant|fast_food|ice_cream)$") to "food",
    Regex("^amenity=(cafe|bar|pub|biergarten|nightclub)$") to "cafes_and_pubs",
    Regex("^amenity=(pharmacy|doctors|dentist|hospital|clinic)$") to "healthcare",
    Regex("^tourism=(hotel|hostel|guest_house|motel|apartment)$") to "hotels",
    Regex("^railway=(station|halt)$") to "stations",
)

/**
 * Web: addPhoto.ts's `addPhotoUrl`. "Add a photo": the OSM object in MapComplete, whose card
 * uploads a picture to Panoramax and sets the object's `panoramax` tag (OSM login there). Null
 * where no theme would open the object.
 */
fun addPhotoUrl(place: Place): String? {
    val category = place.category ?: return null
    if (place.osmType == null || place.osmId == null) return null
    val theme = MAPCOMPLETE_THEMES.firstOrNull { (pattern, _) -> pattern.containsMatchIn(category) }?.second
        ?: return null
    val lat = "%.6f".format(Locale.ROOT, place.lngLat.lat)
    val lon = "%.6f".format(Locale.ROOT, place.lngLat.lon)
    return "https://mapcomplete.org/$theme?z=19&lat=$lat&lon=$lon#${place.osmType}/${place.osmId}"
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
)

/** "Restaurant · Italian", then the place's features as small labels (web: the card's subtitle and place-attributes). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlaceKind(place: Place, language: String, hasReservationLink: Boolean) {
    if (place.isPin || place.isMyLocation) return
    val subtitle = remember(place.id, language) {
        listOfNotNull(kindLabel(place.category, language), cuisineLabel(place.tags["cuisine"], language)).joinToString(" · ")
    }
    val attributes = remember(place.tags, language, hasReservationLink) {
        placeAttributes(place.tags, language, hasReservationLink)
    }
    val line = listOfNotNull(subtitle.ifEmpty { null }, hotelLabel(place)).joinToString(" · ")
    if (line.isNotEmpty()) {
        Text(
            line,
            Modifier.padding(horizontal = 16.dp).testTag("placeKind"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    visitorAccess(place)?.let { access ->
        val context = LocalContext.current
        val message = when (access) {
            VisitorAccess.PRIVATE -> R.string.accessPrivate
            VisitorAccess.NO_PUBLIC_ACCESS -> R.string.accessNoPublic
        }
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { openPage(context, osmUrl(place)) }
                .padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OwmIcon(R.drawable.ic_info, null, size = 20.dp)
            Column {
                Text(stringResource(message), style = MaterialTheme.typography.bodyMedium)
                Text("OpenStreetMap", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
            }
        }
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

/** "4 stars superior": the official classification of a place to stay (OSM `stars`), or null. */
@Composable
fun hotelLabel(place: Place): String? {
    val c = hotelClass(place.category, place.tags["stars"]) ?: return null
    val n = NumberFormat.getInstance(LocalConfiguration.current.locales[0]).format(c.stars)
    return stringResource(if (c.superior) R.string.hotelStarsSuperior else R.string.hotelStars, n)
}

/** Under a result: "★ 4.2 (3)" where it has open reviews (web: CategoryPanel's `ratingBadge`). */
@Composable
fun ResultRating(summary: ReviewSummary?) {
    val average = summary?.average ?: return
    val n = NumberFormat.getInstance(LocalConfiguration.current.locales[0]).format(starsOf(average))
    val label = pluralStringResource(R.plurals.ratingInList, summary.count, n, summary.count)
    Text(
        "★ $n (${summary.count})",
        Modifier.semantics { contentDescription = label }.testTag("resultRating"),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.tertiary,
    )
}

/** Five stars to tap, each a button ("4 stars"). */
@Composable
fun StarButtons(
    onPick: (Int) -> Unit,
    tag: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    val locale = LocalConfiguration.current.locales[0]
    Row(modifier) {
        for (n in 1..5) {
            val label = starsLabel(n.toDouble(), locale)
            Box(
                Modifier
                    .clickable(role = Role.Button, onClickLabel = label) { onPick(n) }
                    .semantics { contentDescription = label }
                    .minimumInteractiveComponentSize()
                    .testTag("$tag$n"),
                contentAlignment = Alignment.Center,
            ) {
                OwmIcon(R.drawable.ic_star, null, size = STAR_SIZE, tint = color)
            }
        }
    }
}

/** A star to tap, in its 48 dp target. */
private val STAR_SIZE = 28.dp


/** A rating as five small stars, read as `label` (web: PlaceReviews' `Stars`). */
@Composable
private fun Stars(filled: Int, label: String, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.tertiary) {
    Row(modifier.semantics { contentDescription = label }, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
        for (n in 1..5) {
            OwmIcon(if (n <= filled) R.drawable.ic_star_filled else R.drawable.ic_star, null, size = 16.dp, tint = color)
        }
    }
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

/**
 * Open reviews of a place, and writing one (web: PlaceReviews). The texts are plain text.
 * `done`: what was just done here (a string resource); without `data` it stands alone.
 */
@Composable
fun PlaceReviewsSection(vm: AppViewModel, place: Place, data: ReviewsResponse?, done: Int?, server: String) {
    val locale = LocalConfiguration.current.locales[0]
    // null: not writing; 0: writing; 1–5: started by tapping that many stars
    var writing by rememberSaveable(place.id) { mutableStateOf<Int?>(null) }
    // the review of this phone in the form instead (a ReviewEdit as JSON: it survives turning the phone)
    var editing by rememberSaveable(place.id) { mutableStateOf<String?>(null) }
    val edit = remember(editing) { editing?.let { Json.decodeFromString<ReviewEdit>(it) } }
    val ownKeys by produceState(emptySet<String>(), data) { value = vm.ownReviewKeys().kids }
    fun closeForms() {
        writing = null
        editing = null
    }
    Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().testTag("placeReviews")) {
        if (data != null && data.count > 0) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.reviews), style = MaterialTheme.typography.titleSmall)
                data.average?.let { avg ->
                    val label = stringResource(R.string.reviewAverage, NumberFormat.getInstance(locale).format((ratingToStars(avg) * 10).roundToInt() / 10.0))
                    Stars(filledStars(avg), label, Modifier.padding(start = 6.dp))
                }
                Text(" · ${data.count}", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (data.reviews.isEmpty()) {
                Text(stringResource(R.string.noReviews), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            // this phone's own first: they must be among the few shown to be edited
            val (own, others) = data.reviews.partition { it.id != null && it.kid in ownKeys }
            val reviews = own + others
            // The service sends up to ten recent reviews. Search them all, not just the preview.
            var query by remember(place.id, data.reviews) { mutableStateOf("") }
            val written = reviews.count { !it.opinion.isNullOrBlank() }
            if (written >= 2) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text(stringResource(R.string.searchReviews, written)) },
                    leadingIcon = { OwmIcon(R.drawable.ic_search, null) },
                    trailingIcon = {
                        if (query.isNotEmpty()) {
                            IconButton(onClick = { query = "" }) { OwmIcon(R.drawable.ic_close, stringResource(R.string.clearSearch)) }
                        }
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("reviewSearch"),
                )
            }
            val term = normalizeQuery(query)
            val visible = if (term.isEmpty()) reviews.take(3) else reviews.filter {
                term in normalizeQuery(it.opinion.orEmpty())
            }
            if (term.isNotEmpty() && visible.isEmpty()) {
                Text(
                    stringResource(R.string.noMatchingReviews),
                    Modifier.padding(top = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (r in visible) key(r.id ?: r) {
                Column(Modifier.padding(top = 6.dp)) {
                    r.rating?.let { rating ->
                        val label = starsLabel((ratingToStars(rating.toDouble()) * 10).roundToInt() / 10.0, locale)
                        Stars(filledStars(rating.toDouble()), label)
                    }
                    r.opinion?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                    if (r.photos.isNotEmpty()) ReviewPhotos(r.photos, server) { vm.reviewPhoto(it, server) }
                    val credit = licensed("${data.source} · ${r.license ?: data.license}", r.url)
                    val modified = if (r.modified) stringResource(R.string.reviewModified) else null
                    val line = buildAnnotatedString {
                        reviewMeta(r, locale).takeIf { it.isNotEmpty() }?.let { append("$it · ") }
                        if (modified != null) append("$modified · ")
                        append(credit)
                    }
                    Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    val id = r.id
                    val kid = r.kid
                    if (edit != null && edit.review.id == id) {
                        ReviewForm("${place.id} $id", initialStars = null, edit.original, vm.reviewNickname, onCancel = { editing = null }) { change ->
                            when (vm.editReview(place, edit, change)) {
                                EditResult.PUBLISHED -> closeForms()
                                EditResult.UNCHANGED -> editing = null
                                EditResult.FAILED -> return@ReviewForm false
                            }
                            true
                        }
                    } else if (id != null && kid != null && kid in ownKeys) {
                        OwnReviewActions(vm, place, OwnReview(id, kid), onEdit = { editing = Json.encodeToString(it) }) { closeForms() }
                    }
                }
            }
        }
        done?.let {
            Text(stringResource(it), Modifier.padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("reviewDone"))
        }
        when {
            data == null -> Unit
            writing != null -> ReviewForm(place.id, writing?.takeIf { it > 0 }, original = null, vm.reviewNickname, onCancel = { writing = null }) { (stars, opinion, nickname) ->
                vm.reviewNickname = nickname.trim()
                vm.publishReview(place, stars, opinion, nickname).also { if (it) closeForms() }
            }
            done == R.string.reviewThanks -> Unit
            data.count > 0 -> TextButton(onClick = { writing = 0 }, Modifier.testTag("writeReview")) {
                Text(stringResource(R.string.writeReview))
            }
            // nothing yet: a rating is one tap away (then the form, which says it's public)
            else -> Column(Modifier.padding(top = 8.dp).testTag("reviewEmpty")) {
                Text(stringResource(R.string.noReviews), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.rateIt), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    StarButtons(onPick = { writing = it }, tag = "quickStar")
                }
                Text(licensed("${data.source} (${data.license})"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/**
 * Stars and a few words, signed on the phone and published openly (web: ReviewForm): a new review,
 * or the edit of one (`original`). `about`: what the form is for; another one starts afresh.
 * `publish`: false when it failed.
 */
@Composable
private fun ReviewForm(
    about: String,
    initialStars: Int?,
    original: ReviewOriginal?,
    lastNickname: String,
    onCancel: () -> Unit,
    publish: suspend (ReviewChange) -> Boolean,
) {
    val locale = LocalConfiguration.current.locales[0]
    val scope = rememberCoroutineScope()
    var stars by rememberSaveable(about) { mutableStateOf(original?.rating?.let(::filledStars) ?: initialStars) }
    var opinion by rememberSaveable(about) { mutableStateOf(original?.opinion.orEmpty()) }
    // the name last used, for a new review; an edit keeps the one the review has
    var nickname by rememberSaveable(about) { mutableStateOf(original?.nickname ?: lastNickname) }
    // (a review written with another app may have longer ones)
    val maxOpinion = maxOf(MAX_OPINION, original?.opinion.orEmpty().length)
    val maxNickname = maxOf(MAX_NICKNAME, original?.nickname.orEmpty().length)
    // idle, sending, failed, empty
    var state by rememberSaveable(about) { mutableStateOf("idle") }
    Column(Modifier.padding(top = 8.dp).testTag("reviewForm")) {
        Text(stringResource(R.string.reviewRating), style = MaterialTheme.typography.labelLarge)
        Row {
            for (n in 1..5) {
                val label = starsLabel(n.toDouble(), locale)
                val on = stars != null && n <= stars!!
                OwmIcon(
                    if (on) R.drawable.ic_star_filled else R.drawable.ic_star,
                    null,
                    Modifier
                        .selectable(selected = stars == n, role = Role.RadioButton) { stars = n }
                        .semantics { contentDescription = label }
                        .padding(10.dp)
                        .testTag("reviewStar$n"),
                    size = STAR_SIZE,
                    tint = if (on) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        OutlinedTextField(
            value = opinion,
            onValueChange = { opinion = it.take(maxOpinion) },
            label = { Text(stringResource(R.string.reviewOpinion)) },
            minLines = 3,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().testTag("reviewOpinion"),
        )
        OutlinedTextField(
            value = nickname,
            onValueChange = { nickname = it.take(maxNickname) },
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
                stringResource(
                    when {
                        state == "empty" -> R.string.reviewNeedsRating
                        original != null -> R.string.reviewChangeFailed
                        else -> R.string.reviewFailed
                    },
                ),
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
                    scope.launch { if (!publish(ReviewChange(stars, opinion, nickname))) state = "failed" }
                },
                enabled = state != "sending",
                modifier = Modifier.testTag("reviewPublish"),
            ) { Text(stringResource(if (original != null) R.string.reviewSave else R.string.reviewPublish)) }
            TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
        }
    }
}

/** Bright on the navigation banner's green (web: .nav-banner .star-button). */
private val Amber = Color(0xFFFBBF24)

/**
 * At the end of a trip to a place, on the navigation banner: "How was it?" with five stars
 * (web: ArrivalRating). A tap only picks the stars; publishing is a second, explicit tap under
 * the notice that it's public. Nothing is sent before that. The caller asks only for places
 * not rated on this phone, and not once turned off.
 */
@Composable
fun ArrivalRating(name: String, onPublish: suspend (stars: Int) -> Boolean, onTurnOff: () -> Unit) {
    val locale = LocalConfiguration.current.locales[0]
    val scope = rememberCoroutineScope()
    var asking by remember { mutableStateOf(true) }
    var picked by remember { mutableStateOf<Int?>(null) }
    // idle, sending, failed, done
    var state by remember { mutableStateOf("idle") }
    if (state == "done") {
        Text(
            stringResource(R.string.reviewThanks),
            Modifier.padding(top = 10.dp).testTag("arrivalThanks").semantics { liveRegion = LiveRegionMode.Polite },
        )
        return
    }
    if (!asking) return
    val question = stringResource(R.string.arrivalRate, name)
    val onBanner = ButtonDefaults.textButtonColors(contentColor = Color.White)
    Column(Modifier.padding(top = 10.dp).testTag("arrivalRating")) {
        val stars = picked
        if (stars == null) {
            Text(question)
            // (the first star under the question's first letter, not its wider tap target)
            StarButtons(onPick = { picked = it }, tag = "arrivalStar", modifier = Modifier.offset(x = (-10).dp), color = Color.White)
            TextButton(onClick = {
                onTurnOff()
                asking = false
            }, colors = onBanner, modifier = Modifier.offset(x = (-12).dp).testTag("arrivalPromptOff")) { Text(stringResource(R.string.reviewPromptOff)) }
        } else {
            val label = starsLabel(stars.toDouble(), locale)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(question, Modifier.weight(1f, fill = false))
                Stars(stars, label, Modifier.padding(start = 6.dp), color = Amber)
            }
            Text(
                stringResource(R.string.arrivalRatePublic),
                Modifier.padding(top = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = Color.White.copy(alpha = 0.85f),
            )
            if (state == "failed") {
                Text(stringResource(R.string.reviewFailed), Modifier.padding(top = 4.dp).testTag("arrivalError"), color = Color(0xFFFDE68A))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                Button(
                    onClick = {
                        state = "sending"
                        scope.launch { state = if (onPublish(stars)) "done" else "failed" }
                    },
                    enabled = state != "sending",
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BannerColor),
                    modifier = Modifier.testTag("arrivalPublish"),
                ) { Text(stringResource(R.string.reviewPublish)) }
                TextButton(onClick = {
                    picked = null
                    state = "idle"
                }, colors = onBanner) { Text(stringResource(R.string.cancel)) }
            }
        }
    }
}

/** Report a problem, edit in OSM, the object on OpenStreetMap (web: PlaceCard's footer). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlaceFooter(vm: AppViewModel, place: Place) {
    val context = LocalContext.current
    var reporting by rememberSaveable(place.id) { mutableStateOf(false) }
    // a place from Overture Maps, not in OSM: where it comes from (web: PlaceCard's place-source)
    val overture = overtureSource(place)
    if (overture != null) {
        Text(
            buildAnnotatedString {
                append(stringResource(R.string.overturePlace))
                append(" ")
                append(licensed(overtureCredit(overture)))
            },
            Modifier.padding(horizontal = 16.dp).padding(top = 12.dp).testTag("overtureSource"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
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
        addPhotoUrl(place)?.let { url ->
            TextButton(onClick = { openPage(context, url) }, Modifier.testTag("addPhoto")) {
                Icon(painterResource(R.drawable.ic_camera), null, Modifier.size(16.dp))
                Text(stringResource(R.string.addPhoto), Modifier.padding(start = 4.dp))
            }
        }
        Text(
            "OpenStreetMap",
            Modifier.clickable(role = Role.Button) { openPage(context, osmUrl(place)) }.padding(8.dp),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (reporting) {
        ReportDialog(
            vm, place.lngLat, place.name.takeIf { !place.isPin && !place.isMyLocation },
            overture = overture?.let { place.tags[OVERTURE_ID].orEmpty() },
            hoursOf = place.takeIf(::hasHours),
        ) { reporting = false }
    }
}

/**
 * "Report a problem": the text becomes a public, anonymous OpenStreetMap note at this spot,
 * which local mappers read and fix; sent through the places service (web: ReportDialog, ADR 0006).
 * With `menuFor` it asks only for the link to that place's menu, which a mapper then adds as
 * `website:menu`. With `hoursOf` that place's opening hours can be picked instead of described.
 */
@Composable
fun ReportDialog(
    vm: AppViewModel,
    at: LngLat,
    name: String?,
    menuFor: Place? = null,
    /** A place from Overture Maps: its id ("" when not known), named in the note. */
    overture: String? = null,
    hoursOf: Place? = null,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<NoteResult?>(null) }
    var blocks by rememberSaveable { mutableStateOf<List<HoursBlock>?>(null) }
    val length = text.trim().length
    val before = hoursOf?.tags["opening_hours"]
    val hours = noteHours(blocks, before, rememberDayNames())
    val labels = HoursLabels(
        hours = stringResource(R.string.openingHours),
        before = stringResource(R.string.hoursBefore),
        unknown = stringResource(R.string.hoursUnknown),
        tags = stringResource(R.string.addPlaceNoteTags),
    )
    val words = if (hours == null) text else hoursNoteText(text, hours, hoursOf?.let(::osmRef), labels)
    // picked hours say it all, without a word
    val enough = if (menuFor != null) parseMenuLink(text) != null else !hours?.value.isNullOrEmpty() || length >= NOTE_MIN
    val tooLong = menuFor == null && noteText(name, words, overture).length > NOTE_LIMIT
    val valid = enough && !tooLong && pickedHours(blocks.orEmpty(), before).problem == null
    LaunchedEffect(text, blocks) { if (result !is NoteResult.Sent) result = null }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(if (menuFor != null) R.string.menuAddTitle else R.string.reportProblem)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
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
                                onValueChange = { text = it },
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
                        if (hoursOf != null) Column(Modifier.padding(top = 8.dp)) {
                            HoursPicker(blocks, before, enabled = !sending) { blocks = it }
                        }
                        Text(
                            stringResource(if (menuFor != null) R.string.menuAddHint else R.string.reportHint),
                            Modifier.padding(top = 6.dp),
                            style = MaterialTheme.typography.bodySmall,
                        )
                        if ((length > 0 && !enough) || tooLong) {
                            Text(
                                stringResource(if (tooLong) R.string.noteTooLong else if (menuFor != null) R.string.menuAddInvalid else R.string.reportTooShort),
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
                            result = if (menuFor != null) vm.reportMenu(menuFor, text, menuNote) else vm.reportProblem(at, name, words, overture)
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
