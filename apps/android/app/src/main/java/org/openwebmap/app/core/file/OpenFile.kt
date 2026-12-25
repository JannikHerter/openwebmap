package org.openwebmap.app.core.file

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.Imported
import org.openwebmap.app.core.importer.Line
import org.openwebmap.app.core.importer.Shape
import org.openwebmap.app.core.importer.toSaved
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.cleanName

/* A file somebody looks at, a port of the web app's file/openFile.ts. */

/**
 * What was read of the files, under a `name` for its headline. `places`: those with a position, for
 * the map and their cards. Only in the app's memory, until it is closed.
 */
class OpenFile(val read: Imported, val name: String, val places: List<Place>) {
    val drawing: List<Shape> get() = read.drawing

    /** The track that is selected at first: none in a file of places or areas. */
    val firstTrack: Int? = drawing.indexOfFirst { shape -> shape.lines.any { it.points.size > 1 } }.takeIf { it >= 0 }

    /** Its number among those of its kind, for one without a name. */
    fun numberOf(shape: Shape): Int = drawing.filter { it.isTrack == shape.isTrack }.indexOf(shape) + 1
}

/** The opened file and the track or area that is selected in it. */
data class OpenedFile(val file: OpenFile, val shape: Int?)

val Shape.isTrack: Boolean get() = lines.isNotEmpty()

private val ENDING = Regex("\\.\\w+$")

/** The file to look at; null when nothing in it has a position. `saved`: what the user has saved. */
fun openFile(names: List<String>, read: Imported, saved: List<SavedPlace>): OpenFile? {
    // (one that is only roughly known would lie next to the track it belongs to)
    val exact = read.items.filter { it.lngLat != null && !it.approximate }
    if (read.drawing.isEmpty() && exact.isEmpty()) return null
    val first = names.firstOrNull().orEmpty().replace(ENDING, "")
    val name = if (names.size > 1) "$first + ${names.size - 1}" else first
    return OpenFile(read, cleanName(name, 200), toSaved(exact, saved).map { it.place })
}

/** A track's points one after another, as the router knows them: no longitude beyond 180°. */
fun followable(lines: List<Line>): List<LngLat> = lines.flatMap { line ->
    line.points.map { if (it.lon in -180.0..180.0) it else it.copy(lon = (it.lon + 180).mod(360.0) - 180) }
}
