package org.openwebmap.app.data

import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import org.openwebmap.app.core.offline.search.IndexDb
import org.openwebmap.app.core.offline.search.IndexRow
import java.io.Closeable
import java.io.File

/** A region search index file, read-only through Android's SQLite. */
class OfflineSearchDb(file: File) : IndexDb, Closeable {
    private val db = SQLiteDatabase.openDatabase(
        file.path,
        null,
        SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
        // not Android's default, which closes and deletes a damaged file at once, under a search
        // still using it: OfflineSearchRegions closes it when no search uses it, the store deletes it
        DatabaseErrorHandler { },
    )

    override fun <T> query(sql: String, args: Array<String>, row: (IndexRow) -> T): List<T> {
        db.rawQuery(sql, args).use { c ->
            val out = ArrayList<T>(c.count.coerceAtLeast(0))
            val r = object : IndexRow {
                override fun long(i: Int): Long = c.getLong(i)
                override fun text(i: Int): String = c.getString(i)
                override fun blob(i: Int): ByteArray = c.getBlob(i)
            }
            while (c.moveToNext()) out += row(r)
            return out
        }
    }

    override fun close() = db.close()
}
