package org.openwebmap.app.core.text

import java.util.Calendar
import java.util.TimeZone

/*
 * The common, simple `opening_hours` values ("Mo-Fr 08:00-18:00; Sa 09:00-14:00", "24/7")
 * evaluated by hand. A port of the web app's place/simpleHours.ts, plus overnight ranges
 * ("Fr 18:00-02:00", or "18:00-26:00"), which the web app hands to the `opening_hours` library: they count as the
 * library counts them, the part after midnight on the next day (Saturday 00:00-02:00), and a
 * later rule for that day replaces it too. Anything else (public holidays, months, weeks,
 * comments, "+", additional-rule commas) gives null: the app then shows the value as it is,
 * without "open now". Times are the place's (web: openingHours.ts `placeNow`, `simpleInfo`).
 */

private val DAYS = listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
private const val DAY = "(?:Mo|Tu|We|Th|Fr|Sa|Su)"
private val DAY_SELECTOR = Regex("^$DAY(?:-$DAY)?(?:,$DAY(?:-$DAY)?)*$")
// an end past midnight may also be written as the hours after it ("18:00-26:00", up to 48:00)
private val RANGE = Regex("^([01]\\d|2[0-3]):([0-5]\\d)-([0-3]\\d|4[0-8]):([0-5]\\d)$")
private val STARTS_WITH_DAY = Regex("^(Mo|Tu|We|Th|Fr|Sa|Su)")

/** Minutes after midnight, from (inclusive) to (exclusive), per weekday, Monday first. */
typealias WeekSchedule = List<List<IntRange>>

private fun daysOf(selector: String): List<Int>? {
    if (!DAY_SELECTOR.matches(selector)) return null
    val out = LinkedHashSet<Int>()
    for (part in selector.split(",")) {
        val ends = part.split("-")
        val from = DAYS.indexOf(ends[0])
        val to = if (ends.size > 1) DAYS.indexOf(ends[1]) else from
        // "Fr-Mo" wraps over the weekend
        for (i in 0 until 7) {
            val d = (from + i) % 7
            out += d
            if (d == to) break
        }
    }
    return out.toList()
}

/** A day's times: those of the day itself, and those after midnight, on the next day. */
private data class DayRanges(val own: List<IntRange>, val nextDay: List<IntRange>)

private fun rangesOf(times: String): DayRanges? {
    if (times == "off" || times == "closed") return DayRanges(emptyList(), emptyList())
    val own = ArrayList<IntRange>()
    val nextDay = ArrayList<IntRange>()
    for (part in times.split(",")) {
        val m = RANGE.matchEntire(part.trim()) ?: return null
        val from = m.groupValues[1].toInt() * 60 + m.groupValues[2].toInt()
        val to = m.groupValues[3].toInt() * 60 + m.groupValues[4].toInt()
        if (to == from || to > 48 * 60) return null
        if (to in (from + 1)..(24 * 60)) {
            own += from until to
        } else if (to > 24 * 60) {
            // "18:00-26:00": until midnight, and the hours after it on the next day
            own += from until 24 * 60
            nextDay += 0 until to - 24 * 60
        } else {
            // overnight: until midnight, and the rest on the next day
            own += from until 24 * 60
            if (to > 0) nextDay += 0 until to
        }
    }
    return DayRanges(own, nextDay)
}

/** The weekly schedule of a simple value, or null if it is not one. */
fun simpleSchedule(value: String): WeekSchedule? {
    val v = value.trim()
    if (v == "24/7") return List(7) { listOf(0 until 24 * 60) }
    if (v.isEmpty() || v.length > 300) return null
    val week = MutableList<List<IntRange>>(7) { emptyList() }
    var any = false
    for (rawRule in v.split(";")) {
        val rule = rawRule.trim()
        if (rule.isEmpty()) continue
        val space = rule.indexOf(' ')
        val head = if (space == -1) rule else rule.substring(0, space)
        val hasDays = STARTS_WITH_DAY.containsMatchIn(head)
        val days = if (hasDays) daysOf(head) else (0..6).toList()
        val ranges = rangesOf(if (hasDays) rule.substring(space + 1).trim() else rule)
        if (days == null || ranges == null || (hasDays && space == -1)) return null
        // a later rule replaces the earlier ones for the days it names, also what ran past
        // midnight into them; then its own nights run into the next days (as the library does)
        for (d in days) week[d] = ranges.own
        if (ranges.nextDay.isNotEmpty()) for (d in days) week[(d + 1) % 7] = (week[(d + 1) % 7] + ranges.nextDay).sortedBy { it.first }
        any = true
    }
    return if (any) week else null
}

private fun weekday(at: Calendar) = (at.get(Calendar.DAY_OF_WEEK) + 5) % 7
private fun minuteOf(at: Calendar) = at.get(Calendar.HOUR_OF_DAY) * 60 + at.get(Calendar.MINUTE)

fun openAt(week: WeekSchedule, at: Calendar): Boolean {
    val m = minuteOf(at)
    return week[weekday(at)].any { m in it }
}

/** The next time within `days` days at which the place opens or closes (epoch ms). */
fun nextChange(week: WeekSchedule, now: Calendar, days: Int = 8): Long? {
    val open = openAt(week, now)
    val start = (now.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }
    for (d in 0..days) {
        val day = (start.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, d) }
        val boundaries = week[weekday(day)].flatMap { listOf(it.first, it.last + 1) }.sorted()
        for (minute in boundaries) {
            val t = (day.clone() as Calendar).apply {
                set(Calendar.HOUR_OF_DAY, minute / 60)
                set(Calendar.MINUTE, minute % 60)
            }
            // 24:00 is the next day's 00:00 (the calendar rolls over by itself)
            if (!t.after(now)) continue
            if (openAt(week, t) != open) return t.timeInMillis
        }
    }
    return null
}

/** All four countries keep Central European time (with the same summer time). */
val PLACE_ZONE: TimeZone = TimeZone.getTimeZone("Europe/Brussels")

/**
 * "Now" on the place's clock: opening hours are wall-clock times of the place, also for
 * someone looking from another time zone (web: `placeNow`).
 */
fun placeNow(nowMs: Long = System.currentTimeMillis()): Calendar = Calendar.getInstance(PLACE_ZONE).apply { timeInMillis = nowMs }

/** One day of the week ahead: which (Calendar.DAY_OF_WEEK), its opening times, and whether it is today. */
data class DayHours(val dayOfWeek: Int, val ranges: List<IntRange>, val today: Boolean)

/** The seven days from today on (web: `simpleInfo`'s week). */
fun weekAhead(week: WeekSchedule, now: Calendar): List<DayHours> = List(7) { d ->
    val day = (now.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, d) }
    DayHours(day.get(Calendar.DAY_OF_WEEK), week[weekday(day)], d == 0)
}

/** "08:00" for minutes after midnight; the end of a day is "24:00" (web: `clock`). */
fun hoursClock(minutes: Int): String =
    if (minutes >= 24 * 60) "24:00" else String.format(java.util.Locale.ROOT, "%02d:%02d", minutes / 60, minutes % 60)
