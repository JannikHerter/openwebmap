package org.openwebmap.app.ui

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
import org.openwebmap.app.core.model.Trail
import org.openwebmap.app.core.model.TrailPlace
import org.openwebmap.app.core.model.TrailSpot
import org.openwebmap.app.core.text.kindLabel

/** The paths, shelters and drinking water under a tap (web: hiking/TrailLayer.tsx `describe`). */
@Composable
internal fun TrailItems(spots: List<TrailSpot>, language: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    for (spot in spots) {
        val (title, facts) = when (spot) {
            is TrailPlace -> {
                val kind = if (spot.spring) stringResource(R.string.trailSpring) else kindLabel("amenity=${spot.kind}", language).orEmpty()
                (spot.name ?: kind) to listOf(kind.takeIf { spot.name != null }, R.string.trailSeasonal.takeIf { spot.seasonal }?.let { stringResource(it) })
            }
            is Trail -> {
                val grade = spot.grade?.let { "T$it · ${stringResource(SAC_NAMES[it - 1])}" }
                val ferrata = if (spot.ferrata) stringResource(R.string.trailFerrata) else null
                (spot.name ?: ferrata ?: grade.orEmpty()) to listOf(
                    ferrata.takeIf { spot.name != null },
                    spot.scale,
                    grade.takeIf { spot.ferrata },
                ).plus(listOfNotNull(
                    R.string.trailRopes.takeIf { spot.ropes },
                    R.string.trailFaint.takeIf { spot.faint },
                    R.string.trailClosed.takeIf { spot.closed },
                ).map { stringResource(it) })
            }
        }
        Text(title, fontWeight = FontWeight.SemiBold)
        val said = facts.filterNotNull().joinToString(" · ")
        if (said.isNotEmpty()) Text(said, style = MaterialTheme.typography.bodyMedium, color = muted)
        Spacer(Modifier.height(8.dp))
    }
    if (spots.any { it is Trail && it.exposed }) {
        Text(stringResource(R.string.trailExposed), style = MaterialTheme.typography.bodySmall, color = muted)
    }
}
