package org.openwebmap.app.ui

import android.content.Intent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.net.toUri
import org.openwebmap.app.R
import org.openwebmap.app.core.api.StreetPicture
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Street-level photos near a place, or a spot of the street photos' layer (web: street/StreetViewer.tsx). */
@Composable
fun StreetViewer(vm: AppViewModel, street: StreetUi) {
    val context = LocalContext.current
    val picture = street.picture
    val alt = "${stringResource(R.string.streetView)}: ${street.name ?: stringResource(R.string.layerStreetPhotos)}"
    Dialog(onDismissRequest = vm::closeStreetPhotos, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize().testTag("streetViewer"), color = Color.Black, contentColor = Color.White) {
            Column(Modifier.safeDrawingPadding()) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.streetPhotos), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    IconButton(onClick = vm::closeStreetPhotos) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
                }
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    if (picture != null) key(street.server, picture.id, picture.url) {
                        StreetPhoto(vm, street.server, picture, alt, showStatus = street.load == Load.DONE)
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        val busy = street.load == Load.LOADING
                        if (picture != null) {
                            FilledTonalIconButton(
                                onClick = { vm.streetStep(picture.prev) },
                                enabled = picture.prev != null && !busy,
                                modifier = Modifier.padding(8.dp).testTag("streetPrev"),
                            ) { OwmIcon(R.drawable.ic_chevron_left, stringResource(R.string.previousPhoto)) }
                        }
                        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                            when {
                                busy && picture == null -> Text(stringResource(R.string.streetLoading))
                                street.load == Load.DONE && picture == null -> Text(stringResource(R.string.streetNone), Modifier.padding(24.dp).testTag("streetNone"))
                                street.load == Load.ERROR -> Surface(color = Color(0xCC000000), shape = LabelShape) {
                                    Text(stringResource(R.string.streetError), Modifier.padding(12.dp).testTag("streetError"), textAlign = TextAlign.Center)
                                }
                                busy -> CircularProgressIndicator(color = Color.White)
                            }
                        }
                        if (picture != null) {
                            FilledTonalIconButton(
                                onClick = { vm.streetStep(picture.next) },
                                enabled = picture.next != null && !busy,
                                modifier = Modifier.padding(8.dp).testTag("streetNext"),
                            ) { OwmIcon(R.drawable.ic_chevron_right, stringResource(R.string.nextPhoto)) }
                        }
                    }
                }
                if (picture != null) {
                    val locale = Locale.forLanguageTag(vm.strings.locale)
                    val taken = picture.takenAt?.let { runCatching { OffsetDateTime.parse(it).format(DateTimeFormatter.ofPattern("MMM yyyy", locale)) }.getOrNull() }
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOfNotNull(taken, stringResource(R.string.streetPanoHint).takeIf { picture.panorama }).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium)
                        }
                        // the author's name is the feed's text: plain text
                        val credit = listOfNotNull(picture.author, picture.license).joinToString(" · ")
                        Text(
                            licensed((if (credit.isNotEmpty()) "© $credit · " else "") + picture.source),
                            Modifier.clickable(role = Role.Button) {
                                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, picture.sourceUrl.toUri())) }
                            }.testTag("streetCredit"),
                            color = Color(0xFF7DD3FC),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

private sealed interface StreetImage {
    data object Loading : StreetImage
    data object Failed : StreetImage
    data class Ready(val bitmap: ImageBitmap) : StreetImage
}

@Composable
private fun StreetPhoto(vm: AppViewModel, server: String, picture: StreetPicture, alt: String, showStatus: Boolean) {
    val maxPx = if (picture.panorama) 4096 else 1600
    var image by remember(maxPx) { mutableStateOf<StreetImage>(StreetImage.Loading) }
    when (val state = image) {
        StreetImage.Loading -> {
            LaunchedEffect(maxPx) {
                val bitmap = vm.photo(picture.url, maxPx, server)
                image = if (bitmap == null) StreetImage.Failed else StreetImage.Ready(bitmap.asImageBitmap())
            }
            if (showStatus) CircularProgressIndicator(color = Color.White)
        }
        StreetImage.Failed -> if (showStatus) {
            // Leave room for the previous and next photo buttons.
            Column(Modifier.padding(horizontal = 64.dp).verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(R.string.streetError), textAlign = TextAlign.Center)
                Button(onClick = { image = StreetImage.Loading }) { Text(stringResource(R.string.tryAgain)) }
            }
        }
        is StreetImage.Ready -> {
            if (picture.panorama) Panorama(state.bitmap, alt)
            else Image(state.bitmap, alt, Modifier.fillMaxSize().testTag("streetPhoto"), contentScale = ContentScale.Fit)
        }
    }
}

/** A 360° picture shown flat: as high as the screen, swiped sideways, starting in its middle (the camera's heading). */
@Composable
private fun Panorama(image: ImageBitmap, alt: String) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scroll = rememberScrollState()
        val height = maxHeight
        val width = height * (image.width.toFloat() / image.height)
        LaunchedEffect(scroll.maxValue) {
            if (scroll.maxValue > 0) scroll.scrollTo(scroll.maxValue / 2)
        }
        Row(Modifier.horizontalScroll(scroll).background(Color.Black)) {
            Image(image, alt, Modifier.height(height).width(width).testTag("streetPhoto"), contentScale = ContentScale.FillBounds)
        }
    }
}
