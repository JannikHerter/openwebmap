package org.openwebmap.app.data

import android.content.Context
import androidx.core.content.edit
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.live.LiveStore
import org.openwebmap.app.core.live.Revocation
import org.openwebmap.app.core.live.StoredShare

/**
 * The running live share (its id, write token and key) and the stops the relay hasn't
 * confirmed yet, in the app's private preferences: a restart of the app goes on with the share
 * and can still stop it (the web app keeps them in `sessionStorage` for the same reason).
 * Not in backups nor in a transfer to a new phone (`res/xml/data_extraction_rules.xml` moves
 * only the settings and the places): a token there would only be a stale one.
 */
class LivePrefs(context: Context) : LiveStore {
    private val store = context.getSharedPreferences("live", Context.MODE_PRIVATE)

    override fun load(): StoredShare? =
        store.getString("share", null)?.let { runCatching { Json.decodeFromString<StoredShare>(it) }.getOrNull() }

    override fun save(share: StoredShare?) = store.edit { putString("share", share?.let { Json.encodeToString(it) }) }

    override fun revocations(): List<Revocation> =
        store.getString("revoke", null)?.let { runCatching { Json.decodeFromString<List<Revocation>>(it) }.getOrNull() } ?: emptyList()

    override fun saveRevocations(list: List<Revocation>) =
        store.edit { putString("revoke", list.takeIf { it.isNotEmpty() }?.let { Json.encodeToString(it) }) }
}
