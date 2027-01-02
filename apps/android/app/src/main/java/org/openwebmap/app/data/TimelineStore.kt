package org.openwebmap.app.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.core.database.sqlite.transaction
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.timeline.LookedUpName
import org.openwebmap.app.core.timeline.TimelinePoint
import org.openwebmap.app.core.timeline.TimelineWrites

/**
 * The timeline's recorded positions (docs/research/2026-12-timeline.md "Storage"): a SQLite
 * file in the app's private storage, through Android's own SQLite (no Room: one table, and the
 * app has no annotation processing). Only the raw positions are stored; visits and trips are
 * computed from them when a day is shown. Beside them: the names the user asked the server for
 * (one place at a time), so a place is asked about once.
 *
 * Private storage is encrypted by the system with a key tied to the screen lock (file-based
 * encryption, required since Android 10). The file is in no cloud backup and not in the
 * device-to-device transfer (data_extraction_rules.xml): it leaves the phone only as a file
 * the user exports.
 */
class TimelineStore(context: Context, name: String? = FILE, now: () -> Long = System::currentTimeMillis) :
    SQLiteOpenHelper(context, name, null, VERSION) {

    private val writes = TimelineWrites(now)

    override fun onConfigure(db: SQLiteDatabase) {
        // deleted positions are overwritten in the file, not only marked free; no write-ahead
        // log (Android's default), where copies of deleted rows would stay until a checkpoint
        db.disableWriteAheadLogging()
        db.rawQuery("PRAGMA secure_delete = ON", null).use { it.moveToFirst() }
    }

    override fun onCreate(db: SQLiteDatabase) {
        // t: wall-clock time in ms (UTC); acc and speed may be missing
        db.execSQL("CREATE TABLE point (t INTEGER NOT NULL PRIMARY KEY, lon REAL NOT NULL, lat REAL NOT NULL, acc REAL, speed REAL)")
        createNames(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) createNames(db)
    }

    // t: the start of the visit it was asked for, so deleting that day deletes the name too
    private fun createNames(db: SQLiteDatabase) =
        db.execSQL("CREATE TABLE name (t INTEGER NOT NULL PRIMARY KEY, lon REAL NOT NULL, lat REAL NOT NULL, name TEXT NOT NULL)")

    /** Adds positions; one with the time of a stored one replaces it. */
    fun add(points: List<TimelinePoint>) = writes.add(points) { kept ->
        writableDatabase.transaction {
            val row = ContentValues()
            for (p in kept) {
                row.clear()
                row.put("t", p.timeMs)
                row.put("lon", p.at.lon)
                row.put("lat", p.at.lat)
                p.accuracyM?.let { row.put("acc", it) } ?: row.putNull("acc")
                p.speedMps?.let { row.put("speed", it) } ?: row.putNull("speed")
                insertWithOnConflict("point", null, row, SQLiteDatabase.CONFLICT_REPLACE)
            }
        }
    }

    /** The positions from `fromMs` (included) to `toMs` (excluded), oldest first. */
    fun between(fromMs: Long, toMs: Long): List<TimelinePoint> =
        readableDatabase.rawQuery(
            "SELECT t, lon, lat, acc, speed FROM point WHERE t >= ? AND t < ? ORDER BY t",
            arrayOf(fromMs.toString(), toMs.toString()),
        ).use { c ->
            val out = ArrayList<TimelinePoint>(c.count.coerceAtLeast(0))
            while (c.moveToNext()) {
                out += TimelinePoint(
                    timeMs = c.getLong(0),
                    at = LngLat(c.getDouble(1), c.getDouble(2)),
                    accuracyM = if (c.isNull(3)) null else c.getDouble(3),
                    speedMps = if (c.isNull(4)) null else c.getDouble(4),
                )
            }
            out
        }

    /** The time of the oldest and newest stored position; null when there is none. */
    fun span(): Pair<Long, Long>? =
        readableDatabase.rawQuery("SELECT min(t), max(t) FROM point", null).use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) to c.getLong(1) else null
        }

    val deletionCount: Int get() = writes.deletionCount

    /** Keeps a name unless the visit was deleted since its positions were read. */
    fun addName(name: LookedUpName, since: Int): Boolean = writes.addName(name, since) {
        val row = ContentValues()
        row.put("t", it.timeMs)
        row.put("lon", it.at.lon)
        row.put("lat", it.at.lat)
        row.put("name", it.name)
        writableDatabase.insertWithOnConflict("name", null, row, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** Every name kept (a few: one per place the user asked about). */
    fun names(): List<LookedUpName> =
        readableDatabase.rawQuery("SELECT t, lon, lat, name FROM name", null).use { c ->
            val out = ArrayList<LookedUpName>(c.count.coerceAtLeast(0))
            while (c.moveToNext()) out += LookedUpName(c.getLong(0), LngLat(c.getDouble(1), c.getDouble(2)), c.getString(3))
            out
        }

    /** Deletes the positions from `fromMs` to `toMs` (a day), and the names asked for then; returns how many positions. */
    fun deleteBetween(fromMs: Long, toMs: Long): Int = writes.delete(fromMs until toMs) {
        val db = writableDatabase
        val range = arrayOf(fromMs.toString(), toMs.toString())
        db.delete("name", "t >= ? AND t < ?", range)
        db.delete("point", "t >= ? AND t < ?", range)
    }

    /** Deletes everything, and gives the space back. */
    fun deleteAll() = writes.delete(Long.MIN_VALUE..Long.MAX_VALUE) {
        writableDatabase.delete("point", null, null)
        writableDatabase.delete("name", null, null)
        writableDatabase.execSQL("VACUUM")
    }

    companion object {
        const val FILE = "timeline.db"
        private const val VERSION = 2
    }
}
