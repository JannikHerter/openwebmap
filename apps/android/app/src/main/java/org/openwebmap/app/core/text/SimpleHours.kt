package org.openwebmap.app.core.text

import java.time.LocalDate
import java.time.Month
import java.time.MonthDay
import java.time.ZoneId
import java.util.Calendar
import java.util.TimeZone

/*
 * The common, simple `opening_hours` values ("Mo-Fr 08:00-18:00; Sa 09:00-14:00", "24/7")
 * evaluated by hand. A port of the web app's place/simpleHours.ts, plus overnight ranges
 * and seasons, which the web app hands to the `opening_hours` library.
 * Anything else (holiday exceptions, weeks, comments, "+", additional-rule commas)
 * gives null. The app then shows the value as it is,
 * without "open now". Times are the place's (web: openingHours.ts `placeNow`, `simpleInfo`).
 */

private val DAYS = listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
private const val DAY = "(?:Mo|Tu|We|Th|Fr|Sa|Su)"
private val DAY_SELECTOR = Regex("^$DAY(?:-$DAY)?(?:,$DAY(?:-$DAY)?)*$")
// an end past midnight may also be written as the hours after it ("18:00-26:00", up to 48:00)
private val RANGE = Regex("^([01]\\d|2[0-3]):([0-5]\\d)-([0-3]\\d|4[0-8]):([0-5]\\d)$")
private val STARTS_WITH_DAY = Regex("^(Mo|Tu|We|Th|Fr|Sa|Su)")

/** Minutes after midnight, from (inclusive) to (exclusive), on a date at the place. */
typealias HoursSchedule = (LocalDate) -> List<IntRange>

private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private val SEASON = Regex("^([A-Z][a-z]{2})(?: ([0-9]{1,2}))?-([A-Z][a-z]{2})(?: ([0-9]{1,2}))? ")

private data class Season(val start: MonthDay, val end: MonthDay) {
    operator fun contains(date: LocalDate): Boolean {
        val day = MonthDay.from(date)
        return if (start <= end) day in start..end else day >= start || day <= end
    }
}

/** "Oct-Mar" or "Oct 28-Feb 25", inclusive. Only accept explicit dates valid every year. */
private fun seasonOf(match: MatchResult): Season? {
    val (from, first, to, last) = match.destructured
    if (from !in MONTHS || to !in MONTHS || first.isEmpty() != last.isEmpty()) return null
    val a = Month.of(MONTHS.indexOf(from) + 1)
    val b = Month.of(MONTHS.indexOf(to) + 1)
    if (first.isEmpty()) return Season(MonthDay.of(a, 1), MonthDay.of(b, b.maxLength()))
    if (first.toInt() !in 1..a.minLength() || last.toInt() !in 1..b.minLength()) return null
    return Season(MonthDay.of(a, first.toInt()), MonthDay.of(b, last.toInt()))
}

private fun daysOf(selector: String): List<Int>? {
    // PH adds no days to a rule already covering every weekday. Otherwise we need a holiday calendar.
    if (selector == "Mo-Su,PH") return (0..6).toList()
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

private data class Rule(val season: Season?, val days: List<Int>, val ranges: DayRanges) {
    fun applies(date: LocalDate) = date.dayOfWeek.value - 1 in days && (season == null || date in season)
}

/** Parse once, then select the rules for each date in the week and next-change search. */
fun simpleSchedule(value: String): HoursSchedule? {
    val v = value.trim()
    if (v == "24/7") return { listOf(0 until 24 * 60) }
    if (v.isEmpty() || v.length > 300) return null
    val rules = mutableListOf<Rule>()
    for (rawRule in v.split(";")) {
        var rule = rawRule.trim()
        if (rule.isEmpty()) continue
        val prefix = SEASON.find(rule)
        val season = if (prefix == null) null else seasonOf(prefix) ?: return null
        if (prefix != null) rule = rule.drop(prefix.value.length).trimStart()
        val space = rule.indexOf(' ')
        val head = if (space == -1) rule else rule.substring(0, space)
        val hasDays = STARTS_WITH_DAY.containsMatchIn(head)
        val days = if (hasDays) daysOf(head) else (0..6).toList()
        val ranges = rangesOf(if (hasDays) rule.substring(space + 1).trim() else rule)
        if (days == null || ranges == null || (hasDays && space == -1)) return null
        rules += Rule(season, days, ranges)
    }
    if (rules.isEmpty()) return null
    // A later rule replaces the hours that begin on its days. A night belongs to the day it begins
    // on, whatever the next day's rule or season says (web: place/nights.ts, which tells why).
    fun rangesOn(date: LocalDate) = rules.lastOrNull { it.applies(date) }?.ranges
    return { date ->
        val own = rangesOn(date)?.own.orEmpty()
        val night = rangesOn(date.minusDays(1))?.nextDay.orEmpty()
        if (night.isEmpty()) own else joined(night + own)
    }
}

/** In order, and what goes on without a break as one. */
private fun joined(ranges: List<IntRange>): List<IntRange> =
    ranges.sortedBy { it.first }.fold(emptyList()) { all, range ->
        val last = all.lastOrNull()
        if (last == null || range.first > last.last + 1) all.plusElement(range)
        else all.dropLast(1).plusElement(last.first..maxOf(last.last, range.last))
    }

private fun Calendar.date() = LocalDate.of(get(Calendar.YEAR), get(Calendar.MONTH) + 1, get(Calendar.DAY_OF_MONTH))
private fun minuteOf(at: Calendar) = at.get(Calendar.HOUR_OF_DAY) * 60 + at.get(Calendar.MINUTE)

fun openAt(schedule: HoursSchedule, at: Calendar): Boolean {
    val m = minuteOf(at)
    return schedule(at.date()).any { m in it }
}

/** The next time within `days` days at which the place opens or closes (epoch ms). */
fun nextChange(schedule: HoursSchedule, now: Calendar, days: Int = 8): Long? {
    val open = openAt(schedule, now)
    val horizon = now.timeInMillis + days * 86_400_000L
    val start = (now.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }
    for (d in 0..days) {
        val day = (start.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, d) }
        val boundaries = schedule(day.date()).flatMap { listOf(it.first, it.last + 1) }.sorted()
        for (minute in boundaries) {
            val t = (day.clone() as Calendar).apply {
                set(Calendar.HOUR_OF_DAY, minute / 60)
                set(Calendar.MINUTE, minute % 60)
            }
            // 24:00 is the next day's 00:00 (the calendar rolls over by itself)
            if (!t.after(now) || t.timeInMillis >= horizon) continue
            if (openAt(schedule, t) != open) return t.timeInMillis
        }
    }
    return null
}

/**
 * "Now" on the place's clock: opening hours are wall-clock times of the place, also for
 * someone looking from another time zone (web: `placeNow`).
 */
fun placeNow(zone: ZoneId, nowMs: Long = System.currentTimeMillis()): Calendar =
    Calendar.getInstance(TimeZone.getTimeZone(zone)).apply { timeInMillis = nowMs }

/** One day of the week ahead: which (Calendar.DAY_OF_WEEK), its opening times, and whether it is today. */
data class DayHours(val dayOfWeek: Int, val ranges: List<IntRange>, val today: Boolean)

/** The seven days from today on (web: `simpleInfo`'s week). */
fun weekAhead(schedule: HoursSchedule, now: Calendar): List<DayHours> = List(7) { d ->
    val day = (now.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, d) }
    DayHours(day.get(Calendar.DAY_OF_WEEK), schedule(day.date()), d == 0)
}

/** "08:00" for minutes after midnight; the end of a day is "24:00" (web: `clock`). */
fun hoursClock(minutes: Int): String =
    if (minutes >= 24 * 60) "24:00" else String.format(java.util.Locale.ROOT, "%02d:%02d", minutes / 60, minutes % 60)
