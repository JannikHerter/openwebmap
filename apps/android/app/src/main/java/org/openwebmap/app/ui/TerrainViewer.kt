package org.openwebmap.app.ui

import android.annotation.SuppressLint
import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.CreditLine
import org.openwebmap.app.core.api.ImageryNote
import org.openwebmap.app.core.api.GROUND_FROM
import org.openwebmap.app.core.api.imageryNotes
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.STYLE_ORIGIN
import org.openwebmap.app.map.TerrainClient

/** The settled camera and actual visible area, sent by the bundled terrain.mjs. */
private data class TerrainView(val center: LngLat, val zoom: Double, val bearing: Double, val pitch: Double, val bounds: BBox)

private fun terrainView(data: String): TerrainView? {
    val v = data.split(',').map { it.toDoubleOrNull()?.takeIf(Double::isFinite) ?: return null }
    if (v.size != 9) return null
    return TerrainView(LngLat(v[0], v[1]), v[2], v[3], v[4], BBox(v[5], v[6], v[7], v[8]))
}

/** A full-screen look around, like the street viewer. Navigation stays on MapLibre Native. */
@SuppressLint("SetJavaScriptEnabled") // bundled modules only, no JS interface or network access
@Composable
internal fun TerrainViewer(
    controller: MapController,
    prefs: Prefs,
    language: String,
    dark: Boolean,
    onSatellite: (BaseLayer) -> Unit,
    onMoved: () -> Unit,
    onClose: () -> Unit,
    onFailure: () -> Unit,
) {
    val satellite = prefs.baseLayer == BaseLayer.SATELLITE
    val context = LocalContext.current
    val app = (context.applicationContext as OwmApp).container
    val archives = app.archiveVersions
    fun styleVersion() = archives.generation to archives.useLocalShields(prefs.serverUrl)
    val version by produceState(styleVersion(), archives, prefs.serverUrl) {
        val changed = { value = styleVersion() }
        archives.onChange(changed)
        changed()
        awaitDispose { archives.removeListener(changed) }
    }
    var camera by remember { mutableStateOf<TerrainView?>(null) }
    var moved by remember { mutableStateOf(false) }
    fun finish(failed: Boolean) {
        val view = camera
        // Just looking and closing leaves a followed location and the map's camera intent intact.
        if (moved && view != null) {
            onMoved()
            controller.leaveTerrain(view.center, view.zoom, view.bearing)
        } else if (!failed && controller.tilted) controller.toggle3d()
        if (failed) onFailure() else onClose()
    }
    val close = { finish(false) }
    // Rebuild for a replacement archive or a server that needs shields drawn from the roads.
    val renderer = remember(satellite, version) { runCatching { WebView(context) }.getOrNull() }
    if (renderer == null) {
        LaunchedEffect(Unit) { finish(true) }
        return
    }
    val wifi by app.connectivity.unmeteredWifi.collectAsStateWithLifecycle()
    val ground = !satellite && wifi != null && (camera?.zoom ?: 0.0) >= GROUND_FROM
    var credit by remember(satellite, ground) { mutableStateOf<ImageryNote?>(null) }
    var creditLine by remember(satellite) { mutableStateOf(CreditLine()) }
    LaunchedEffect(camera, satellite, ground) {
        val view = camera ?: return@LaunchedEffect
        if (satellite || ground) imageryNotes(app.http, view.bounds, view.zoom, tilted = true, ground = ground).collect {
            credit = it.takeUnless { ground && it.credits.isEmpty() }
        }
    }

    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize().testTag("terrainViewer")) {
            key(satellite, version) {
                val kind = when {
                    satellite -> if (dark) MapStyleKind.SATELLITE_DARK else MapStyleKind.SATELLITE
                    dark -> MapStyleKind.DARK
                    else -> MapStyleKind.LIGHT
                }
                var ready by remember { mutableStateOf(false) }
                val client = remember {
                    val center = camera?.center ?: controller.center
                    val zoom = camera?.zoom ?: controller.zoom
                    val bearing = camera?.bearing ?: controller.map.cameraPosition.bearing
                    val pitch = camera?.pitch ?: 61.0
                    val region = servedRegion.value.bounds
                    TerrainClient(
                        context.assets, app, prefs.serverUrl, kind, language, prefs.layers, center,
                        "${center.lon},${center.lat},$zoom,$bearing,$pitch,${region.west},${region.south},${region.east},${region.north}",
                        onView = { data ->
                            if (data == "moved") moved = true
                            else terrainView(data)?.let { camera = it; ready = true }
                        },
                        onFailure = { finish(true) },
                    )
                }
                LaunchedEffect(ready, ground) {
                    if (ready && !satellite) client.setGroundColours(ground)
                }
                // A missing/old system WebView or unavailable WebGL must leave the map usable.
                LaunchedEffect(ready) {
                    if (!ready) {
                        delay(20_000)
                        finish(true)
                    }
                }
                val label = stringResource(R.string.layerTerrain)
                AndroidView(
                    modifier = Modifier.fillMaxSize().semantics { contentDescription = label },
                    factory = {
                        renderer.apply {
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.blockNetworkLoads = true
                            // This view only loads the local origin, including its worker and tiles.
                            settings.safeBrowsingEnabled = false
                            settings.javaScriptEnabled = true
                            webViewClient = client
                            loadUrl("$STYLE_ORIGIN/index.html")
                        }
                    },
                    onReset = null,
                    onRelease = { client.close(); it.destroy() },
                )
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(12.dp)) {
                    MapButton(R.drawable.ic_close, stringResource(R.string.close), close, Modifier.align(Alignment.TopStart).testTag("closeTerrain"))
                    Column(
                        Modifier.align(Alignment.TopEnd).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MapButton(
                            if (satellite) R.drawable.ic_globe else R.drawable.ic_satellite,
                            stringResource(if (satellite) R.string.map else R.string.layerSatellite),
                            { onSatellite(if (satellite) BaseLayer.MAP else BaseLayer.SATELLITE) },
                        )
                        if (ready) ZoomButtons { client.zoomBy(it) }
                    }
                    if (!ready) CircularProgressIndicator(Modifier.align(Alignment.Center))
                    Row(Modifier.align(Alignment.BottomEnd), verticalAlignment = Alignment.Bottom) {
                        // (as on the flat map: whole for a moment, then behind the button)
                        val note = credit
                        val line = creditLine.inView(note)
                        SideEffect { creditLine = line }
                        if (line.shown && ready) CreditTimeout(note?.credits) { creditLine = line.stood(note) }
                        imageryText(note)?.takeIf { line.shown || note?.credits.isNullOrEmpty() }?.let {
                            Surface(Modifier.weight(1f, fill = false).testTag("terrainCredit"), shape = LabelShape) {
                                Text(it, Modifier.padding(6.dp), style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        MapCreditsButton(satellite || ground, imagery = note)
                    }
                }
            }
        }
    }
}

@Composable
internal fun imageryText(note: ImageryNote?): AnnotatedString? = when (note) {
    null -> null
    ImageryNote.ZoomIn -> AnnotatedString(stringResource(R.string.imageryZoomIn))
    ImageryNote.NoneHere -> AnnotatedString(stringResource(R.string.imageryNoneHere))
    ImageryNote.Unknown -> licensed(stringResource(R.string.imageryCreditUnknown), IMAGERY_SOURCES)
    is ImageryNote.Credit -> licensed("${stringResource(R.string.imageryCredit)}: ${note.attributions.joinToString(" · ")}")
}
