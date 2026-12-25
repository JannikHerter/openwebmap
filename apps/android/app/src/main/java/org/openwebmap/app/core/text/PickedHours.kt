package org.openwebmap.app.core.text

import java.io.Serializable

/*
 * Opening hours picked in a report or for a missing place (ui/HoursPickerUi.kt), and the
 * `opening_hours` value for the note (ADR 0006): a volunteer pastes it into OpenStreetMap as it
 * is, so it must say what was picked and nothing else. A port of the web app's ui/pickedHours.ts,
 * with the same cases (packages/shared/src/fixtures/picked-hours.tsv): change both.
 */

/** Minutes after midnight. A night ends after 24:00: until two is 26 * 60. */
data class HoursSpan(val from: Int, val to: Int)

/** Monday to Sunday, then public holidays. No spans: closed. Null: nobody said. */
typealias PickedWeek = List<List<HoursSpan>?>

private val DAYS = listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su", "PH")
const val HOLIDAYS = 7
val WEEKDAYS = (0..6).toList()
private const val DAY_MIN = 24 * 60
private const val ALWAYS = "00:00-24:00"

private fun timesOf(spans: List<HoursSpan>): String =
    spans.joinToString(",") { (a, b) -> "${hoursClock(a)}-${hoursClock(if (b > DAY_MIN) b - DAY_MIN else b)}" }.ifEmpty { "off" }

/** "Mo-We,Fr". */
private fun daysText(days: List<Int>): String {
    val runs = mutableListOf<MutableList<Int>>()
    for (d in days) {
        val run = runs.lastOrNull()
        if (run != null && d < HOLIDAYS && run.last() == d - 1) run += d else runs += mutableListOf(d)
    }
    return runs.joinToString(",") { run -> listOf(run.first(), run.last()).distinct().joinToString("-") { DAYS[it] } }
}

private class WrittenRule(val times: String, var days: List<Int>, var joint: String = "; ")

/** The value in its usual form, days with the same hours together; "" when nobody said a day. */
fun writeHours(week: PickedWeek): String {
    val holidays = week[HOLIDAYS]?.let(::timesOf)
    val groups = WEEKDAYS.filter { week[it] != null }.groupBy { timesOf(week[it].orEmpty()) }
    if (groups[ALWAYS]?.size == 7 && (holidays ?: ALWAYS) == ALWAYS) return "24/7"

    // Does somebody's night run into this day?
    fun nightInto(d: Int) = week[(d + 6) % 7].orEmpty().any { it.to > DAY_MIN }
    val rules = groups.filterKeys { it != "off" }.map { (times, days) -> WrittenRule(times, days) }.toMutableList()
    groups["off"]?.let { closed ->
        // A rule replaces its whole calendar day, also what the rules before it left of the evening
        // before. So a closed day after a night comes first, and hours after one are added (",").
        rules.add(if (closed.any(::nightInto)) 0 else rules.size, WrittenRule("off", closed))
    }
    val written = mutableSetOf<Int>()
    for (rule in rules) {
        if (rule.days.any { nightInto(it) && (it + 6) % 7 in written }) rule.joint = ", "
        written += rule.days
    }
    if (holidays != null) {
        // last, or the weekday's rule would replace it
        val last = rules.lastOrNull()
        if (last?.times == holidays && last.joint == "; ") last.days += HOLIDAYS
        else rules += WrittenRule(holidays, listOf(HOLIDAYS))
    }
    return rules.withIndex().joinToString("") { (i, rule) -> "${if (i > 0) rule.joint else ""}${daysText(rule.days)} ${rule.times}" }
}

/** Whether hours of a day run into each other, or a night into the next day's. */
private fun overlaps(week: PickedWeek): Boolean = week.withIndex().any { (d, spans) ->
    spans.orEmpty().withIndex().any { (i, span) ->
        val next = spans?.getOrNull(i + 1)
        val morning = if (d < HOLIDAYS) week[(d + 1) % 7]?.firstOrNull() else null
        if (next != null) span.to > next.from else morning != null && span.to - DAY_MIN > morning.from
    }
}

private val DAY = "(?:${DAYS.joinToString("|")})"
private const val TIMES = """\d{1,2}:\d\d\s*-\s*\d{1,2}:\d\d"""
private val RULE = Regex("""^(?:($DAY(?:\s*[-,]\s*$DAY)*)\s+)?(24/7|off|closed|$TIMES(?:\s*,\s*$TIMES)*)\s*(;|,|$)\s*""")
private val NUMBER = Regex("""\d+""")

private fun readDays(text: String): List<Int>? = text.split(",").flatMap { part ->
    val ends = part.split("-").map { DAYS.indexOf(it.trim()) }
    val from = ends.first()
    val to = ends.last()
    if (ends.size > 2 || (from != to && (from == HOLIDAYS || to == HOLIDAYS))) return null
    // "Fr-Mo" goes on over the weekend
    if (from == HOLIDAYS) listOf(from) else (0..(to - from + 7) % 7).map { (from + it) % 7 }
}

private fun readTimes(text: String): List<HoursSpan>? {
    if (text == "24/7") return listOf(HoursSpan(0, DAY_MIN))
    if (text == "off" || text == "closed") return emptyList()
    return text.split(",").map { part ->
        val (h1, m1, h2, m2) = NUMBER.findAll(part).map { it.value.toInt() }.toList()
        val from = h1 * 60 + m1
        val to = h2 * 60 + m2
        val end = if (to < from) to + DAY_MIN else to
        if (from >= DAY_MIN || m1 > 59 || m2 > 59 || end == from || end - from > DAY_MIN) return null
        HoursSpan(from, end)
    }
}

/**
 * The week of a value the picker can show completely. Null for everything else (seasons, sunset,
 * comments, school holidays, rules that mean something else than they seem to). A night belongs to
 * the day it begins on, also where a later rule would cut it at midnight (ADR 0006).
 */
fun readHours(value: String): PickedWeek? {
    val week = MutableList<List<HoursSpan>?>(8) { null }
    var rest = value.trim()
    var added = false
    do {
        val rule = RULE.find(rest) ?: return null
        val (days, times, joint) = rule.destructured
        if (days.isNotEmpty() && times == "24/7") return null
        val on = (if (days.isEmpty()) WEEKDAYS else readDays(days)) ?: return null
        val spans = readTimes(times) ?: return null
        val holiday = HOLIDAYS in on
        // a weekday's rule after the holidays' counts on a holiday too, and hours after a comma are
        // added to the weekday's
        if (week[HOLIDAYS] != null && !holiday) return null
        if (added && (days.isEmpty() || (holiday && spans.isNotEmpty()))) return null
        for (d in on) week[d] = (if (added && spans.isNotEmpty()) week[d].orEmpty() + spans else spans).sortedBy { it.from }
        added = joint == ","
        rest = rest.substring(rule.value.length)
    } while (rest.isNotEmpty() || added)
    return week.takeIf { !overlaps(it) }
}

enum class HoursKind { OPEN, CLOSED, ALWAYS }

/** From and until as picked, minutes of the day ("until 02:00" is 120); null: not yet. */
data class PickedSpan(val from: Int? = null, val to: Int? = null) : Serializable

/** Days with the same hours, as the picker shows and changes them. A day is in one block at most. */
data class HoursBlock(
    val id: Int,
    val days: List<Int> = emptyList(),
    val kind: HoursKind = HoursKind.OPEN,
    val spans: List<PickedSpan> = listOf(PickedSpan()),
) : Serializable

/** One more, empty block at the end. */
fun withBlock(blocks: List<HoursBlock>): List<HoursBlock> = blocks + HoursBlock((blocks.maxOfOrNull { it.id } ?: 0) + 1)

/** The blocks to start with: the hours the map has, if they can be shown, else an empty one. */
fun blocksOf(value: String?): List<HoursBlock> {
    val week = value?.let(::readHours) ?: return withBlock(emptyList())
    return (0..HOLIDAYS).filter { week[it] != null }.groupBy { timesOf(week[it].orEmpty()) }.entries.mapIndexed { i, (times, days) ->
        HoursBlock(
            id = i + 1,
            days = days,
            kind = when (times) {
                "off" -> HoursKind.CLOSED
                ALWAYS -> HoursKind.ALWAYS
                else -> HoursKind.OPEN
            },
            spans = week[days.first()].orEmpty().map { PickedSpan(it.from, it.to % DAY_MIN) }.ifEmpty { listOf(PickedSpan()) },
        )
    }
}

/** These days for this block. They leave the others, and a block without its last day goes. */
fun withDays(blocks: List<HoursBlock>, id: Int, days: List<Int>): List<HoursBlock> = blocks.mapNotNull { block ->
    if (block.id == id) return@mapNotNull block.copy(days = days)
    val left = block.days - days.toSet()
    block.copy(days = left).takeIf { left.isNotEmpty() || block.days.isEmpty() }
}

/** A break in the last hours: "08:00-18:00" becomes "08:00-?, ?-18:00". */
fun withBreak(spans: List<PickedSpan>): List<PickedSpan> =
    spans.dropLast(1) + PickedSpan(from = spans.lastOrNull()?.from) + PickedSpan(to = spans.lastOrNull()?.to)

/** The hours before and after a break as one again; [i]: those after it. */
fun withoutBreak(spans: List<PickedSpan>, i: Int): List<PickedSpan> =
    spans.mapIndexedNotNull { k, span -> if (k == i) null else if (k == i - 1) span.copy(to = spans[i].to) else span }

enum class HoursProblem { INCOMPLETE, OVERLAP }

/**
 * [value]: the new `opening_hours`; "" when nothing was picked or it's what the map has.
 * [unknown]: weekdays nobody said anything about: a note names them, they aren't closed.
 * [problem]: why the blocks aren't a week yet.
 */
data class PickedHours(val value: String = "", val unknown: List<Int> = emptyList(), val problem: HoursProblem? = null)

fun pickedHours(blocks: List<HoursBlock>, before: String? = null): PickedHours {
    val week = MutableList<List<HoursSpan>?>(8) { null }
    for ((_, days, kind, spans) in blocks) {
        val times = if (kind == HoursKind.OPEN) spans else emptyList()
        if (days.isEmpty() && kind == HoursKind.OPEN && times.all { it.from == null && it.to == null }) continue
        val hours = times.map { (from, to) ->
            if (from == null || to == null) return PickedHours(problem = HoursProblem.INCOMPLETE)
            // from midnight to midnight is all day, from eight to eight a mistake
            if (from == to && from != 0) return PickedHours(problem = HoursProblem.OVERLAP)
            HoursSpan(from, if (to <= from) to + DAY_MIN else to)
        }
        if (days.isEmpty()) return PickedHours(problem = HoursProblem.INCOMPLETE)
        // (not sorted: after 20:00-00:30, "01:00-04:00" is meant for the next day, not this morning)
        for (d in days) week[d] = if (kind == HoursKind.ALWAYS) listOf(HoursSpan(0, DAY_MIN)) else hours
    }
    if (overlaps(week)) return PickedHours(problem = HoursProblem.OVERLAP)
    val value = writeHours(week)
    if (value.isEmpty() || before?.let(::readHours)?.let(::writeHours) == value) return PickedHours()
    return PickedHours(value, WEEKDAYS.filter { week[it] == null })
}

/** Opening hours for a note: the new value as a tag, and what to say about it (web: reportNote.ts). */
data class NoteHours(
    /** `opening_hours` as picked; "" when they are only described in words. */
    val value: String,
    /** What the map has so far, if it has any: a mapper compares the two. */
    val before: String? = null,
    /** The names of the days nobody said anything about ("Sat, Sun"). */
    val unknown: String = "",
)

/**
 * What the blocks say, for the note: null when the picker is closed or says nothing new. Hours
 * too detailed to be picked are described in words, and the note names the old value.
 */
fun noteHours(blocks: List<HoursBlock>?, before: String?, dayName: (Int) -> String): NoteHours? {
    val picked = pickedHours(blocks ?: return null, before)
    val detailed = !before.isNullOrEmpty() && readHours(before) == null
    if (picked.problem != null || (picked.value.isEmpty() && !detailed)) return null
    return NoteHours(picked.value, before, picked.unknown.joinToString(", ", transform = dayName))
}

/** The words around the hours, in the user's language. */
data class HoursLabels(val hours: String, val before: String, val unknown: String, val tags: String)

/**
 * A report's words with the picked hours: old and new value, what isn't known, the object
 * ("node/123"), and the tag on a line of its own, to be pasted as it is (web: reportNote.ts).
 */
fun hoursNoteText(words: String, hours: NoteHours, osm: String?, labels: HoursLabels): String = listOfNotNull(
    words.trim().ifEmpty { labels.hours },
    hours.before?.replace(Regex("\\s+"), " ")?.trim()?.ifEmpty { null }?.let { "${labels.before}: $it" },
    hours.unknown.ifEmpty { null }?.let { "${labels.unknown}: $it" },
    osm?.let { "https://www.openstreetmap.org/$it" },
    hours.value.ifEmpty { null }?.let { "\n${labels.tags}:\nopening_hours=$it" },
).joinToString("\n")
