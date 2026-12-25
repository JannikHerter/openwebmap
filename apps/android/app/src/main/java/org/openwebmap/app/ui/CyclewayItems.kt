package org.openwebmap.app.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Cycleway
import org.openwebmap.app.core.model.CyclewayKind

@get:StringRes
private val CyclewayKind.label: Int
    get() = when (this) {
        CyclewayKind.TRACK -> R.string.cycleTrack
        CyclewayKind.STREET -> R.string.cycleStreet
        CyclewayKind.SHARED -> R.string.cycleWalkers
        CyclewayKind.LANE -> R.string.cycleLane
        CyclewayKind.ADVISORY -> R.string.cycleAdvisory
        CyclewayKind.BUS -> R.string.cycleBus
        CyclewayKind.NONE -> R.string.cycleNoneHere
    }

/** The cycle tracks and lanes under a tap (web: RoutePopups.tsx). */
@Composable
internal fun CyclewayItems(cycleways: List<Cycleway>) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    for (c in cycleways) {
        Text(stringResource(c.kind.label), fontWeight = FontWeight.SemiBold)
        val facts = listOfNotNull(
            R.string.cycleOwn.takeIf { c.own },
            R.string.cycleFarm.takeIf { c.farm },
            R.string.cycleSigns.takeIf { c.signs },
            R.string.cycleBothSides.takeIf { c.bothSides },
            R.string.cycleAgainst.takeIf { c.against },
            R.string.cycleGuests.takeIf { c.kind == CyclewayKind.STREET },
        ).map { stringResource(it) }
        // (often there is no more to say)
        if (facts.isNotEmpty()) Text(facts.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = muted)
        Spacer(Modifier.height(8.dp))
    }
}
