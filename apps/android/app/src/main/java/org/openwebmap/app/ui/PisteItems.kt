package org.openwebmap.app.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.NordicStyle
import org.openwebmap.app.core.model.Piste
import org.openwebmap.app.core.model.PisteKind
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.formatDuration

@get:StringRes
private val PisteKind.label: Int
    get() = when (this) {
        PisteKind.DOWNHILL -> R.string.pisteDownhill
        PisteKind.NORDIC -> R.string.pisteNordic
        PisteKind.SLED -> R.string.pisteSled
        PisteKind.HIKE -> R.string.pisteHike
        PisteKind.OFFPISTE -> R.string.pisteOffpiste
        PisteKind.SKITOUR -> R.string.pisteSkitour
        PisteKind.CONNECTION -> R.string.pisteConnection
        PisteKind.PARK -> R.string.pistePark
        PisteKind.PLAY -> R.string.pistePlay
        PisteKind.CABLE_CAR -> R.string.liftCableCar
        PisteKind.GONDOLA -> R.string.liftGondola
        PisteKind.MIXED_LIFT -> R.string.liftMixed
        PisteKind.CHAIR_LIFT -> R.string.liftChair
        PisteKind.FUNICULAR -> R.string.liftFunicular
        PisteKind.DRAG_LIFT -> R.string.liftDrag
        PisteKind.MAGIC_CARPET -> R.string.liftCarpet
    }

private val LEVELS = listOf(R.string.pisteUnknown, R.string.pisteNovice, R.string.pisteEasy, R.string.pisteIntermediate, R.string.pisteAdvanced)

/** The pistes and lifts under a tap, and what the map can't know about them (web: RoutePopups.tsx). */
@Composable
internal fun PisteItems(pistes: List<Piste>, strings: AppStrings) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    for (p in pistes) {
        val kind = stringResource(p.kind.label)
        // (OSM text: plain text)
        Text(p.name ?: kind, fontWeight = FontWeight.SemiBold)
        val facts = listOfNotNull(
            kind.takeIf { p.name != null },
            p.level?.let { stringResource(LEVELS[it]) },
            if (p.ungroomed) stringResource(R.string.pisteUngroomed) else null,
            when (p.style) {
                NordicStyle.CLASSIC -> stringResource(R.string.pisteClassic)
                NordicStyle.SKATING -> stringResource(R.string.pisteSkating)
                NordicStyle.BOTH -> stringResource(R.string.pisteBothStyles)
                null -> null
            },
            if (p.lit) stringResource(R.string.pisteLit) else null,
            p.seats?.let { stringResource(R.string.liftSeats, it) },
            p.minutes?.let { formatDuration(it * 60.0, strings) },
            if (p.winter) stringResource(R.string.liftWinter) else null,
        )
        Text(facts.joinToString(" · "), Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.bodyMedium, color = muted)
    }
    val notes = pistes.map {
        when {
            it.kind.isLift -> R.string.liftNote
            it.kind.isUnsecured -> R.string.pisteUnsecured
            else -> R.string.pisteNote
        }
    }.distinct()
    for (note in notes) Text(stringResource(note), Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.bodyMedium, color = muted)
}
