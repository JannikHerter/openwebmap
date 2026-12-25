package org.openwebmap.app.ui

import android.content.Context
import android.content.Intent
import android.icu.text.MeasureFormat
import android.icu.text.NumberFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle as ComposeTextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import org.openwebmap.app.R
import org.openwebmap.app.core.api.Forecast
import org.openwebmap.app.core.api.PlaceDescription
import org.openwebmap.app.core.api.PlaceFacts
import org.openwebmap.app.core.api.PlaceMedia
import org.openwebmap.app.core.api.PlacePhoto
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.model.HourAhead
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.hoursAhead
import org.openwebmap.app.core.place.cardFacts
import org.openwebmap.app.core.place.factValue
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.nextChange
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.foreignLanguageName
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.weekAhead
import org.openwebmap.app.core.text.hoursClock
import org.openwebmap.app.core.text.simpleSchedule
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Calendar
import java.util.Locale
import kotlin.math.roundToInt

/** Opens a page of the web in the browser; only https ones (the addresses come from servers). */
internal fun openPage(context: Context, url: String) {
    if (!url.startsWith("https://")) return
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) }
}

/** "Open now · closes 18:00" for opening hours simple enough to work out; null otherwise. */
@Composable
internal fun openState(hours: String, zone: ZoneId): Pair<Boolean, String>? {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val week = remember(hours) { simpleSchedule(hours) } ?: return null
    // on the place's clock, also for someone looking from another time zone (web: `placeNow`)
    val now = placeNow(zone)
    val open = openAt(week, now)
    val change = nextChange(week, now)
    val word = stringResource(if (open) R.string.openNow else R.string.closedNow)
    if (change == null) return open to word
    // today: the time; another day: with its name
    val at = placeNow(zone, change)
    val sameDay = at.get(Calendar.DAY_OF_YEAR) == now.get(Calendar.DAY_OF_YEAR) && at.get(Calendar.YEAR) == now.get(Calendar.YEAR)
    val time = clockTime(context, change, zone)
    val whenText = if (sameDay) time else "${at.getDisplayName(Calendar.DAY_OF_WEEK, Calendar.SHORT, locale)} $time"
    return open to "$word · ${stringResource(if (open) R.string.closesAt else R.string.opensAt, whenText)}"
}

/**
 * The seven days from today with their opening times, today in bold (web: PlaceCard.tsx's
 * `oh-week` table); for the simple values only, as the state above it.
 */
@Composable
internal fun WeekHours(hours: String, zone: ZoneId) {
    val week = remember(hours) { simpleSchedule(hours) } ?: return
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val now = placeNow(zone)
    Column(Modifier.padding(start = 56.dp, end = 16.dp, bottom = 8.dp).testTag("weekHours")) {
        for (day in weekAhead(week, now)) {
            val name = (now.clone() as Calendar).apply { set(Calendar.DAY_OF_WEEK, day.dayOfWeek) }.getDisplayName(Calendar.DAY_OF_WEEK, Calendar.SHORT, locale).orEmpty()
            val ranges = day.ranges.joinToString(", ") { r ->
                fun clock(minutes: Int) = if (minutes >= 24 * 60) hoursClock(minutes)
                else clockTime(context, (now.clone() as Calendar).apply {
                    set(Calendar.HOUR_OF_DAY, minutes / 60)
                    set(Calendar.MINUTE, minutes % 60)
                }.timeInMillis, zone)
                "${clock(r.first)}–${clock(r.last + 1)}"
            }.ifEmpty { "–" }
            Row {
                val weight = if (day.today) FontWeight.SemiBold else FontWeight.Normal
                Text(name, Modifier.width(56.dp), fontWeight = weight, style = MaterialTheme.typography.bodyMedium)
                Text(ranges, fontWeight = weight, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

/** Photos with their credits, and a few sentences about the place. */
@Composable
internal fun PlaceMediaSection(vm: AppViewModel, media: PlaceMedia, place: Place, server: String, downloaded: Boolean) {
    val context = LocalContext.current
    // Keep an excerpt someone has started reading in place when the photos arrive.
    val textFirst = remember(place.id, server) { downloaded }
    @Composable fun Photos() {
        // The full gallery can arrive while the first photo is still downloading.
        if (media.photos.isNotEmpty()) key(server, media.photos.first().url) {
            PlacePhotos(media.photos, place.name) { vm.photo(it, 640, server)?.asImageBitmap() }
        }
    }
    if (!textFirst) Photos()
    media.description?.let { about ->
        var open by remember(place.id, server) { mutableStateOf(false) }
        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("placeDescription")) {
            Text(
                about.text.take(1200),
                Modifier.clickable(role = Role.Button) { open = !open },
                style = MaterialTheme.typography.bodyMedium.inLanguage(about.lang),
                maxLines = if (open) 30 else 4,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                licensed(listOfNotNull(
                    if (downloaded) stringResource(R.string.downloadedCopy) else null,
                    stringResource(R.string.readMoreAt, sourceName(vm, about)),
                    about.license.take(30).takeIf { it.isNotBlank() },
                ).joinToString(" · ")),
                Modifier.padding(top = 4.dp).clickable(role = Role.Button) { openPage(context, about.url) },
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
        }
    }
    if (textFirst) Photos()
    // the travel guide's lines about it (web: PlaceCard's place-travel)
    media.travel?.let { guide ->
        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("placeTravel")) {
            Text(stringResource(R.string.travelGuide), style = MaterialTheme.typography.titleSmall)
            Text(guide.text.take(800), style = MaterialTheme.typography.bodyMedium.inLanguage(guide.lang), maxLines = 6, overflow = TextOverflow.Ellipsis)
            // CC BY-SA, like the description: the source and its licence
            Text(
                licensed(listOf(sourceName(vm, guide), guide.license.take(30)).filter { it.isNotBlank() }.joinToString(" · ")),
                Modifier.padding(top = 4.dp).clickable(role = Role.Button) { openPage(context, guide.url) },
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
        }
    }
}

private fun factLabel(id: String): Int = when (id) {
    "population" -> R.string.factPopulation
    "visitors" -> R.string.factVisitors
    "students" -> R.string.factStudents
    "capacity" -> R.string.factCapacity
    "elevation" -> R.string.factElevation
    "height" -> R.string.factHeight
    "length" -> R.string.factLength
    "area" -> R.string.factArea
    "depth" -> R.string.factDepth
    "prominence" -> R.string.factProminence
    "opened" -> R.string.factOpened
    "began" -> R.string.factBegan
    "founded" -> R.string.factFounded
    "architect" -> R.string.factArchitect
    "creator" -> R.string.factCreator
    else -> R.string.factStyle
}

/** Up to four facts, two in a row: how high, how old, by whom, how many people (web: SightFacts.tsx). */
@Composable
internal fun PlaceFactsSection(place: Place, known: PlaceFacts?, locale: Locale) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val units = LocalDistanceUnits.current
    val facts = remember(place, known) { cardFacts(place, known) }
    if (facts.isEmpty()) return
    HorizontalDivider(Modifier.padding(top = 12.dp))
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("placeFacts"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in facts.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            for (fact in row) Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
                Text(stringResource(factLabel(fact.id)), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    factValue(fact, units, locale, { resources.getString(R.string.factDecade, it) }, { resources.getString(R.string.factCentury, it) }),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            if (row.size == 1) Box(Modifier.weight(1f))
        }
        // (not for OSM's elevation alone)
        if (known != null && facts.any { fact -> known.items.any { it === fact } }) Text(
            "Wikidata",
            Modifier.clickable(role = Role.Button) { openPage(context, known.url) },
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
        )
    }
}

/** "Wikipedia", or "Wikipedia (in German)" for a text in another language than the UI's (web: PlaceCard's SourceLink). */
@Composable
private fun sourceName(vm: AppViewModel, text: PlaceDescription): String {
    val source = text.source.take(30)
    val foreign = foreignLanguageName(text.lang, vm.strings.language) ?: return source
    return stringResource(R.string.sourceInLanguage, source, foreign.take(30))
}

/** The text's language for its line breaking and hyphenation (a German text in the English UI). */
private fun ComposeTextStyle.inLanguage(lang: String?): ComposeTextStyle =
    lang?.takeIf { it.isNotBlank() }?.let { runCatching { copy(localeList = LocaleList(it)) }.getOrNull() } ?: this

/** Fetch and decode the visible photos first, leaving room for the rest of the card's requests. */
@Composable
internal fun PlacePhotos(photos: List<PlacePhoto>, name: String, load: suspend (String) -> ImageBitmap?) {
    val context = LocalContext.current
    val shown = remember(photos) { photos.take(6) }
    // Reserve room for the longest credit so scrolling sideways doesn't shift the card.
    val lines = if (shown.any { it.kind == "street" || it.via == "nearby" }) 3 else 2
    LazyRow(
        Modifier.fillMaxWidth().testTag("placePhotos"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(shown.size) { i ->
            val photo = shown[i]
            PhotoTile(photo, name, lines, load) { openPage(context, photo.sourceUrl) }
        }
    }
}

@Composable
private fun PhotoTile(photo: PlacePhoto, name: String, lines: Int, load: suspend (String) -> ImageBitmap?, onClick: () -> Unit) {
    val path = photo.smallUrl ?: photo.url
    // A replacement photo must never show the previous bitmap under its new credit.
    val image by key(path) { produceState<ImageBitmap?>(null) { value = load(path) } }
    // its credit belongs to the photo (the licences ask for it): author, licence, where it is from
    val credit = listOfNotNull(photo.author?.take(40), photo.license?.take(24), photo.source.take(24).takeIf { it.isNotEmpty() }).joinToString(" · ")
    Column(Modifier.width(180.dp).clickable(role = Role.Button, onClick = onClick)) {
        Box(Modifier.fillMaxWidth().height(120.dp).clip(RoundedCornerShape(12.dp))) {
            Surface(Modifier.matchParentSize(), color = MaterialTheme.colorScheme.surfaceContainerHigh) {}
            image?.let {
                Image(it, stringResource(R.string.photoOf, name.take(60)), Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            } ?: OwmIcon(R.drawable.ic_image, null, Modifier.align(Alignment.Center), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // what it is when it isn't simply a photo of the place (web: PlaceMedia's Attribution)
        val label = when {
            photo.kind == "street" -> stringResource(R.string.streetView)
            photo.via == "nearby" -> stringResource(R.string.photoNearby)
            else -> null
        }
        Text(
            licensed(label?.let { "$it · $credit" } ?: stringResource(R.string.photoCredit, credit)),
            Modifier.padding(top = 2.dp),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            // (with a label in front, three lines keep the licence on a 180 dp tile)
            minLines = lines,
            maxLines = lines,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun skyWord(sky: String): Int = when (sky) {
    "clear" -> R.string.skyClear
    "partly" -> R.string.skyPartly
    "fog" -> R.string.skyFog
    "drizzle" -> R.string.skyDrizzle
    "rain" -> R.string.skyRain
    "sleet" -> R.string.skySleet
    "snow" -> R.string.skySnow
    "showers" -> R.string.skyShowers
    "thunder" -> R.string.skyThunder
    else -> R.string.skyCloudy
}

private fun skyIcon(sky: String): Int = when (sky) {
    "drizzle", "rain", "sleet", "snow", "showers", "thunder" -> R.drawable.ic_rain
    "clear" -> R.drawable.ic_sun
    else -> R.drawable.ic_cloud
}

/** DWD writes station names in capitals: "KOELN/BONN" becomes "Koeln/Bonn". */
internal fun stationName(name: String): String =
    name.lowercase(Locale.ROOT).replace(Regex("(^|[\\s/(.-])(\\p{L})")) { it.groupValues[1] + it.groupValues[2].uppercase(Locale.ROOT) }

/**
 * The next 24 hours in a row that scrolls, on the clock of the place, and said so where the
 * phone's shows another time (web: Forecast.tsx `ForecastHours`).
 */
@Composable
private fun ForecastHours(hours: List<HourAhead>, zone: ZoneId) {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val units = LocalDistanceUnits.current
    val measures = remember(locale) {
        MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.SHORT, NumberFormat.getInstance(locale).apply { maximumFractionDigits = 1 })
    }
    // a dry day needs no empty line
    val rainLine = hours.any { it.wet }
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    if (hours.any { isElsewhere(it.start, zone) }) {
        Text(
            "${stringResource(R.string.forecastHours)} · ${stringResource(R.string.localTimeLabel)}",
            style = MaterialTheme.typography.labelMedium,
            color = quiet,
        )
    }
    LazyRow(Modifier.padding(top = 2.dp, bottom = 6.dp).testTag("forecastHours"), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        items(hours) { hour ->
            val time = clockTime(context, hour.start, zone)
            val degrees = "${hour.tempC.roundToInt()}°"
            val rain = if (hour.wet) measures.format(Measure(hour.precipMm, MeasureUnit.MILLIMETER)) else null
            val wind = hour.windKph?.let {
                val unit = if (units == DistanceUnits.MILES) MeasureUnit.MILE_PER_HOUR else MeasureUnit.KILOMETER_PER_HOUR
                measures.format(Measure((it / units.kmPerUnit).roundToInt(), unit))
            }
            val spoken = listOfNotNull(
                time,
                stringResource(skyWord(hour.sky)),
                degrees,
                rain?.let { "${stringResource(R.string.forecastRain)} $it" },
                wind?.let { "${stringResource(R.string.forecastWind)} $it" },
            ).joinToString(", ")
            Column(Modifier.clearAndSetSemantics { contentDescription = spoken }, horizontalAlignment = Alignment.CenterHorizontally) {
                Text(time, style = MaterialTheme.typography.labelMedium, color = quiet)
                OwmIcon(skyIcon(hour.sky), null, size = 18.dp)
                Text(degrees, style = MaterialTheme.typography.bodyMedium)
                // a dry hour keeps the line, so that the wind stays in its row
                if (rainLine) Text(rain.orEmpty(), style = MaterialTheme.typography.labelSmall)
                Text(wind.orEmpty(), style = MaterialTheme.typography.labelSmall, color = quiet)
            }
        }
    }
}

/** The weather now and of the next days; a tap on it opens the next hours. */
@Composable
internal fun ForecastSection(forecast: Forecast, placeId: String, zone: ZoneId) {
    val now = forecast.hours.firstOrNull() ?: return
    val locale = LocalConfiguration.current.locales[0]
    val hours = remember(forecast) { hoursAhead(forecast.hours) }
    var open by rememberSaveable(placeId) { mutableStateOf(false) }
    val toggle = { open = !open }
    Column(Modifier.padding(start = 16.dp, end = 16.dp).testTag("placeForecast")) {
        Row(
            Modifier.fillMaxWidth()
                .clickable(onClickLabel = stringResource(R.string.forecastHours), role = Role.Button, onClick = toggle)
                .semantics { if (open) collapse { toggle(); true } else expand { toggle(); true } }
                .heightIn(min = 48.dp)
                .testTag("forecastNow"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OwmIcon(skyIcon(now.sky), null, size = 20.dp)
            Text(
                "${stringResource(R.string.forecast)}: ${now.tempC.roundToInt()}° ${stringResource(skyWord(now.sky))}",
                Modifier.weight(1f, fill = false).padding(horizontal = 8.dp),
                fontWeight = FontWeight.SemiBold,
            )
            OwmIcon(R.drawable.ic_chevron_down, null, Modifier.rotate(if (open) 180f else 0f), size = 18.dp)
        }
        if (open) ForecastHours(hours, zone)
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            for (day in forecast.days.take(6)) {
                val weekday = runCatching { LocalDate.parse(day.date).dayOfWeek.getDisplayName(TextStyle.SHORT, locale) }.getOrDefault("")
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(weekday, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OwmIcon(skyIcon(day.sky), stringResource(skyWord(day.sky)), size = 18.dp)
                    Text("${day.maxC.roundToInt()}° / ${day.minC.roundToInt()}°", style = MaterialTheme.typography.bodyMedium)
                    if (day.precipMm >= 0.5) Text("${day.precipMm.roundToInt()} mm", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        Text(
            licensed(
                if (forecast.source == "metno") stringResource(R.string.forecastSourceMetno)
                else stringResource(R.string.forecastSource, stationName(forecast.station.name).take(40)),
            ),
            Modifier.padding(top = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
internal fun SectionDivider() = HorizontalDivider(Modifier.padding(top = 12.dp))
