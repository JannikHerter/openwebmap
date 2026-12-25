package org.openwebmap.app.ui

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.Icon
import android.widget.Toast
import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import androidx.core.graphics.createBitmap
import java.util.UUID
import org.openwebmap.app.MainActivity
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place

internal const val ROUTE_SHORTCUT = "org.openwebmap.app.ROUTE_SHORTCUT"

/** `name`: the user's for a pinned trip, else the shortcut is called as the destination. */
@Composable
internal fun PinRouteButton(link: String?, to: Place?, name: String?, @DrawableRes icon: Int, modifier: Modifier = Modifier, enabled: Boolean = true) {
    if (link == null || to == null) return
    val context = LocalContext.current
    val launcher = remember(context) {
        context.getSystemService(ShortcutManager::class.java)?.takeIf { it.isRequestPinShortcutSupported }
    } ?: return
    TextButton(
        onClick = {
            // The launcher asks for confirmation. A successful request can still be cancelled.
            val requested = try {
                launcher.requestPinShortcut(routeShortcut(context, link, name ?: to.name, icon), null)
            } catch (_: IllegalStateException) {
                false // activity no longer in the foreground
            }
            if (!requested) Toast.makeText(context, R.string.pinRouteFailed, Toast.LENGTH_SHORT).show()
        },
        enabled = enabled,
        modifier = modifier.testTag("pinRoute"),
    ) {
        OwmIcon(R.drawable.ic_home, null, size = 16.dp)
        Text(stringResource(R.string.pinRoute), Modifier.padding(start = 6.dp))
    }
}

/** Reopen the same trip directly in the app, including on self-hosted servers without verified links. */
internal fun routeShortcut(context: Context, link: String, name: String, @DrawableRes icon: Int): ShortcutInfo {
    // Keep the mode glyph inside the adaptive icon's mask on every launcher.
    val bitmap = createBitmap(216, 216)
    bitmap.eraseColor(context.getColor(R.color.launcherBackground))
    context.getDrawable(icon)!!.mutate().apply {
        setTint(Color.WHITE)
        setBounds(48, 48, 168, 168)
        draw(Canvas(bitmap))
    }
    // Android can back up shortcut intents separately. Keep the link in private preferences
    // excluded from backup, dropping cancelled and removed shortcuts on the next request.
    val store = context.getSharedPreferences(ROUTE_SHORTCUT, Context.MODE_PRIVATE)
    val pinned = context.getSystemService(ShortcutManager::class.java)!!.pinnedShortcuts.map { it.id }
    val id = pinned.firstOrNull { store.getString(it, null) == link } ?: UUID.randomUUID().toString()
    store.edit {
        for (old in store.all.keys) if (old !in pinned) remove(old)
        putString(id, link)
    }
    return ShortcutInfo.Builder(context, id)
        .setShortLabel(name.ifBlank { context.getString(R.string.directions) })
        .setIcon(Icon.createWithAdaptiveBitmap(bitmap))
        .setIntent(Intent(context, MainActivity::class.java).setAction(ROUTE_SHORTCUT).putExtra("id", id))
        .build()
}
