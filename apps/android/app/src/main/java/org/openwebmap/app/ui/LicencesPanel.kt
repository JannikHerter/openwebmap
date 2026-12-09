package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.data.LicenceGroup
import org.openwebmap.app.data.parseLicences

/** The libraries in the app and their licences, which their licences ask to ship with it. */
@Composable
fun LicencesPanel(vm: AppViewModel) {
    val resources = LocalResources.current
    val groups by produceState<List<LicenceGroup>?>(null, resources) {
        value = withContext(Dispatchers.IO) {
            resources.openRawResource(R.raw.aboutlibraries).bufferedReader().use { parseLicences(it.readText()) }
        }
    }
    Column(Modifier.testTag("licencesPanel")) {
        PanelHeader(stringResource(R.string.openSourceLicences), onBack = { vm.back() })
        LazyColumn(Modifier.testTag("licencesList")) {
            item {
                Text(
                    stringResource(R.string.licencesIntro),
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (group in groups.orEmpty()) {
                item(key = "title:${group.id}") { Title(group.name) }
                items(group.libraries, key = { "${group.id}:${it.id}" }) { lib ->
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                        Text("${lib.name} ${lib.version}".trim(), style = MaterialTheme.typography.bodyLarge)
                        lib.by?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                item(key = "text:${group.id}") { LicenceText(group) }
            }
            item { Gap(24.dp) }
        }
    }
}

@Composable
private fun LicenceText(group: LicenceGroup) {
    var open by rememberSaveable(group.id) { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 4.dp)) {
        TextButton(onClick = { open = !open }, Modifier.testTag("licenceToggle:${group.id}")) {
            Text(stringResource(if (open) R.string.licenceHideText else R.string.licenceShowText))
        }
        if (open) {
            Text(
                group.text,
                Modifier.padding(horizontal = 12.dp).testTag("licenceText:${group.id}"),
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
