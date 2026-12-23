package org.openwebmap.app.core.model

import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule
import java.time.LocalDate
import java.time.ZoneId

/** Custom hours stay on the selected date, even if the list is reopened after midnight. */
sealed interface NearbyHours {
    data object Now : NearbyHours
    /** On the clocks of [zone], the searched area's. */
    data class At(val day: LocalDate, val hour: Int, val zone: ZoneId) : NearbyHours {
        val local = day.atTime(hour, 0).atZone(zone)
        val millis = local.toInstant().toEpochMilli()
    }

    /** The moment meant (epoch ms). */
    fun at(): Long = when (this) {
        Now -> System.currentTimeMillis()
        is At -> millis
    }
}

/** Omit the missing hour when the clocks go forward. Both copies in autumn have the same schedule. */
fun hoursOn(day: LocalDate, zone: ZoneId) = (0..23).map { NearbyHours.At(day, it, zone) }.filter { it.local.hour == it.hour }

/** On the place's own clock at that moment. Unknown or unsupported opening hours cannot confirm a match. */
fun Place.isOpenAt(atMs: Long): Boolean =
    tags["opening_hours"]?.let(::simpleSchedule)?.let { openAt(it, placeNow(zoneAt(lngLat), atMs)) } == true
