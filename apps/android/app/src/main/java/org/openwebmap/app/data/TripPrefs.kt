package org.openwebmap.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import org.openwebmap.app.core.nav.TripStore

/**
 * The trip under way, in the app's private preferences: in no backup and no transfer to a new
 * phone, like `LivePrefs`. Two files, since each is written as a whole.
 */
class TripPrefs(private val context: Context) : TripStore {
    private fun file(name: String) = context.getSharedPreferences(name, Context.MODE_PRIVATE)
    private fun SharedPreferences.text() = getString("text", null)
    private fun SharedPreferences.save(text: String?) = edit { if (text == null) clear() else putString("text", text) }

    override fun trip() = file("trip").text()
    override fun route() = file("trip-route").text()
    override fun saveTrip(text: String?) = file("trip").save(text)
    override fun saveRoute(text: String?) = file("trip-route").save(text)
}
