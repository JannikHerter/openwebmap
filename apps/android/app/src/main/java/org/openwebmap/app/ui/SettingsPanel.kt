package org.openwebmap.app.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.annotation.DrawableRes
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import org.openwebmap.app.BuildConfig
import org.openwebmap.app.R
import org.openwebmap.app.data.Accent
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.update.AppUpdater
import org.openwebmap.app.update.UpdateState

@Composable
fun SettingsPanel(vm: AppViewModel, prefs: Prefs, requestLocation: () -> Unit = {}) {
    val context = LocalContext.current
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("settingsPanel")) {
        PanelHeader(stringResource(R.string.settings), onBack = { vm.back() })

        // what is changed most first; the server, set once, near the end
        Title(stringResource(R.string.map))
        SwitchRow(stringResource(R.string.layerTraffic), prefs.showTraffic) { vm.setShowTraffic(it) }
        SwitchRow(stringResource(R.string.layerSatellite), prefs.baseLayer == BaseLayer.SATELLITE) {
            vm.setBaseLayer(if (it) BaseLayer.SATELLITE else BaseLayer.MAP)
        }
        SwitchRow(
            stringResource(R.string.alwaysShowScale), prefs.alwaysShowScale, Modifier.testTag("alwaysShowScale"),
            hint = stringResource(R.string.alwaysShowScaleHint), onChange = vm::setAlwaysShowScale,
        )

        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = vm::openOffline).heightIn(min = 52.dp)
                .padding(horizontal = 16.dp, vertical = 4.dp).testTag("openOffline"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).padding(end = 12.dp)) {
                Text(stringResource(R.string.offlineMaps))
                Text(stringResource(R.string.offlineMapsHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            OwmIcon(R.drawable.ic_chevron_right, null, size = 20.dp)
        }

        Title(stringResource(R.string.navigation))
        VoiceMenu(prefs.voiceMode, vm::setVoiceMode) { label, open ->
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).heightIn(min = 52.dp)
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.voiceGuidance))
                    Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                OwmIcon(R.drawable.ic_chevron_down, null, size = 20.dp)
            }
        }
        GuidanceVoiceSetting(vm.strings.locale, prefs.guidanceVoice, vm::setGuidanceVoice)
        SwitchRow(stringResource(R.string.navigationNorthUp), prefs.navigationNorthUp, onChange = vm::setNavigationNorthUp)
        SwitchRow(stringResource(R.string.simulation), prefs.simulate, hint = stringResource(R.string.simulationHint)) { vm.setSimulate(it) }

        Title(stringResource(R.string.distanceUnits))
        FlowRow(Modifier.selectableGroup()) {
            for ((units, label) in listOf(
                DistanceUnits.KILOMETRES to R.string.kilometres,
                DistanceUnits.MILES to R.string.miles,
            )) {
                val selected = prefs.distanceUnits == units
                Row(
                    Modifier.selectable(selected, role = Role.RadioButton) { vm.setDistanceUnits(units) }
                        .heightIn(min = 48.dp).padding(horizontal = 16.dp).testTag("distanceUnits:${units.name}"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = selected, onClick = null)
                    Text(stringResource(label), Modifier.padding(start = 12.dp))
                }
            }
        }

        Title(stringResource(R.string.liveShare))
        LiveShareSettings(vm)
        Title(stringResource(R.string.timeline))
        TimelineSettings(vm, prefs, requestLocation)
        Title(stringResource(R.string.yourData))
        SwitchRow(
            stringResource(R.string.rememberRecent), prefs.rememberRecent,
            hint = stringResource(R.string.rememberRecentHint), onChange = vm::setRememberRecent,
        )
        DataSettings(vm)
        Title(stringResource(R.string.yourReviews))
        ReviewKeySettings(vm)

        Title(stringResource(R.string.theme))
        for ((choice, label) in listOf(
            ThemeChoice.SYSTEM to R.string.themeSystem,
            ThemeChoice.LIGHT to R.string.themeLight,
            ThemeChoice.DARK to R.string.themeDark,
        )) {
            Row(
                Modifier.fillMaxWidth().selectable(prefs.theme == choice, role = Role.RadioButton) { vm.setTheme(choice) }
                    .heightIn(min = 48.dp).padding(horizontal = 16.dp).testTag("theme:${choice.name}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = prefs.theme == choice, onClick = null)
                Text(stringResource(label), Modifier.padding(start = 12.dp))
            }
        }
        AccentSettings(vm, prefs)

        // Android 13+: the language of this app alone, in the system's settings
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Title(stringResource(R.string.language))
            TextButton(
                onClick = {
                    runCatching {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_LOCALE_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                        )
                    }
                },
                Modifier.padding(horizontal = 8.dp),
            ) { Text(stringResource(R.string.languageSystem)) }
        }

        Title(stringResource(R.string.server))
        ServerField(prefs.serverUrl, onSave = { vm.setServerUrl(it) })

        // only in the APK from GitHub: F-Droid and Google Play update the app themselves
        if (vm.updates.available) {
            Title(stringResource(R.string.channelUpdates))
            UpdateSettings(vm.updates, prefs.updateCheck)
        }

        HorizontalDivider(Modifier.padding(top = 12.dp))
        About()
        FlowRow(Modifier.padding(horizontal = 4.dp, vertical = 4.dp)) {
            // what works in which country: a page of the server in use
            if (prefs.serverUrl.isNotEmpty()) {
                val url = prefs.serverUrl.trimEnd('/') + stringResource(R.string.coveragePath)
                TextButton(onClick = { openPage(context, url) }, Modifier.testTag("openCoverage")) {
                    Text(stringResource(R.string.aboutCoverage))
                }
            }
            // the imprint and privacy policy of the server the app was built for (the publisher's,
            // also when the user has entered another server), in German or English
            val legalBase = BuildConfig.DEFAULT_SERVER_URL.trimEnd('/')
            if (legalBase.isNotEmpty()) {
                for ((label, path) in listOf(
                    R.string.legalNotice to R.string.legalNoticePath,
                    R.string.privacyPolicy to R.string.privacyPolicyPath,
                )) {
                    val url = legalBase + stringResource(path)
                    TextButton(onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) } }) {
                        Text(stringResource(label))
                    }
                }
            }
            // the libraries in the app and their licences (in the APK, no server needed)
            TextButton(onClick = vm::openLicences, Modifier.testTag("openLicences")) {
                Text(stringResource(R.string.openSourceLicences))
            }
        }
        Gap(24.dp)
    }
}

/** The accent: a swatch each (the colour as the app would draw it now), or the device's. */
@Composable
private fun AccentSettings(vm: AppViewModel, prefs: Prefs) {
    Text(
        stringResource(R.string.accent),
        Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
        style = MaterialTheme.typography.bodyLarge,
    )
    if (deviceColorsAvailable) {
        SwitchRow(
            stringResource(R.string.deviceColors),
            prefs.deviceColors,
            Modifier.testTag("deviceColors"),
        ) { vm.setDeviceColors(it) }
        if (prefs.deviceColors) return
    }
    val dark = isDark(prefs.theme)
    FlowRow(Modifier.padding(horizontal = 10.dp).selectableGroup()) {
        for ((accent, name) in listOf(
            Accent.GREEN to R.string.accentGreen,
            Accent.TEAL to R.string.accentTeal,
            Accent.BLUE to R.string.accentBlue,
            Accent.PURPLE to R.string.accentPurple,
            Accent.PINK to R.string.accentPink,
            Accent.ORANGE to R.string.accentOrange,
        )) {
            val selected = prefs.accent == accent
            val label = stringResource(name)
            Box(
                Modifier.size(52.dp).clip(CircleShape)
                    .selectable(selected, role = Role.RadioButton) { vm.setAccent(accent) }
                    .semantics { contentDescription = label }
                    .testTag("accent:${accent.name}"),
                contentAlignment = Alignment.Center,
            ) {
                val ring = if (selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurface, CircleShape).padding(4.dp) else Modifier
                Box(
                    ring.size(36.dp).clip(CircleShape).background(accentColor(accent, dark)),
                    contentAlignment = Alignment.Center,
                ) {
                    if (selected) OwmIcon(R.drawable.ic_check, null, size = 20.dp, tint = colorScheme(dark, accent).onPrimary)
                }
            }
        }
    }
}

@Composable
internal fun Title(text: String) {
    Text(
        text,
        Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
    )
}

@Composable
internal fun SwitchRow(
    label: String,
    checked: Boolean,
    modifier: Modifier = Modifier,
    hint: String? = null,
    @DrawableRes icon: Int? = null,
    onChange: (Boolean) -> Unit,
) {
    Row(
        modifier.fillMaxWidth().toggleable(checked, role = Role.Switch, onValueChange = onChange).heightIn(min = 52.dp)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.let { OwmIcon(it, null, Modifier.padding(end = 16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(label)
            hint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Composable
private fun UpdateSettings(updates: AppUpdater, on: Boolean) {
    val state by updates.state.collectAsStateWithLifecycle()
    val server = BuildConfig.DEFAULT_SERVER_URL.toUri().host.orEmpty()
    SwitchRow(
        stringResource(R.string.updateCheck), on, Modifier.testTag("updateCheck"),
        hint = stringResource(R.string.updateCheckHint, server),
    ) { updates.setEnabled(it) }
    when (val s = state) {
        is UpdateState.Downloading -> Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
            Text(stringResource(R.string.updateDownloading, s.release.version), style = MaterialTheme.typography.bodyMedium)
            if (s.percent != null) {
                LinearProgressIndicator(progress = { s.percent / 100f }, Modifier.fillMaxWidth().padding(top = 8.dp))
            } else {
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 8.dp))
            }
        }
        is UpdateState.Available, is UpdateState.Ready -> TextButton(
            onClick = updates::update,
            Modifier.padding(horizontal = 8.dp).testTag("updateNow"),
        ) {
            val label = if (s is UpdateState.Ready) R.string.updateInstallReady else R.string.updateInstall
            Text(stringResource(label, s.release.version))
        }
        null -> Unit
    }
}

