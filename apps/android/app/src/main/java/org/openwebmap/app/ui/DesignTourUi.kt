package org.openwebmap.app.ui

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.text.formatDuration

/*
 * "Hike up here" on a goal's card: up to three Tours to it, each a start and an end with the
 * time door to door (core/outing/Design.kt). Choosing one makes it the trip, with an Outing
 * around it (web: outing/DesignTour.tsx).
 */

@Composable
internal fun DesignTourCard(vm: AppViewModel, design: TourDesign) {
    val context = LocalContext.current
    OutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("designTour")) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_mountain, null, size = 18.dp)
                Text(stringResource(R.string.designTour), Modifier.weight(1f).padding(start = 6.dp), style = MaterialTheme.typography.titleSmall)
                IconButton(onClick = { vm.designTourTo(null) }) {
                    OwmIcon(R.drawable.ic_close, stringResource(R.string.close), size = 18.dp)
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((a, label, icon) in listOf(
                    Triple(ApproachMode.TRANSIT, R.string.outingByTransit, R.drawable.ic_train),
                    Triple(ApproachMode.CAR, R.string.outingByCar, R.drawable.ic_car),
                )) {
                    FilterChip(
                        design.approach == a,
                        { if (design.approach != a) vm.designTourTo(design.goal, a) },
                        { Text(stringResource(label)) },
                        Modifier.testTag("design-${a.name.lowercase()}"),
                        leadingIcon = { OwmIcon(icon, null, size = 16.dp) },
                    )
                }
            }
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            when (design.status) {
                OutingStatus.BUSY -> Text(stringResource(R.string.designTourBusy), color = muted)
                OutingStatus.NO_START -> Text(stringResource(R.string.outingNoStart), color = MaterialTheme.colorScheme.error)
                OutingStatus.FAILED -> Text(stringResource(R.string.designTourFailed), color = MaterialTheme.colorScheme.error)
                else -> if (design.suggestions.isEmpty()) {
                    Text(
                        stringResource(
                            when {
                                design.starts > 0 -> R.string.designTourNoConnection
                                design.approach == ApproachMode.CAR -> R.string.designTourNoCarPark
                                else -> R.string.designTourNoStop
                            },
                        ),
                        color = MaterialTheme.colorScheme.error,
                    )
                } else {
                    for ((i, s) in design.suggestions.withIndex()) {
                        OutlinedCard(Modifier.fillMaxWidth().clickable { vm.chooseTour(s) }.testTag("designOption$i")) {
                            Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    if (s.start.place.id == s.end.place.id) stringResource(R.string.designTourThereAndBack, s.start.place.name)
                                    else stringResource(R.string.designTourFromTo, s.start.place.name, s.end.place.name),
                                    fontWeight = FontWeight.SemiBold,
                                )
                                val leave = localDateTime(
                                    context, s.leave,
                                    DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY or DateUtils.FORMAT_SHOW_DATE or
                                        DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_SHOW_TIME,
                                    design.home?.let(::zoneAt),
                                )
                                Text(
                                    stringResource(
                                        R.string.designTourTimes,
                                        formatDuration(s.hikeS, vm.strings),
                                        formatDuration(s.totalS, vm.strings),
                                        leave,
                                    ),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = muted,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
