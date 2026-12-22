package org.openwebmap.app.core.model

import org.openwebmap.app.core.text.PLACE_ZONE
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule
import java.time.LocalDate
import java.util.Calendar

/** Custom hours stay on the selected date, even if the list is reopened after midnight. */
sealed interface NearbyHours {
    data object Now : NearbyHours
    data class At(val day: LocalDate, val hour: Int) : NearbyHours {
        val local = day.atTime(hour, 0).atZone(PLACE_ZONE.toZoneId())
        val millis = local.toInstant().toEpochMilli()
    }

    fun clock(): Calendar = when (this) {
        Now -> placeNow()
        is At -> placeNow(millis)
    }
}

/** Omit the missing hour when the clocks go forward. Both copies in autumn have the same schedule. */
fun hoursOn(day: LocalDate) = (0..23).map { NearbyHours.At(day, it) }.filter { it.local.hour == it.hour }

/** Unknown or unsupported opening hours cannot confirm a match. */
fun Place.isOpenAt(at: Calendar): Boolean =
    tags["opening_hours"]?.let(::simpleSchedule)?.let { openAt(it, at) } == true
