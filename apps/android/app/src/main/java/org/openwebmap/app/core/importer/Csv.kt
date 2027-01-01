package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat

/* CSV files, a port of the web app's importer/csv.ts. */

/** The rows of a CSV file. A quoted cell can have line breaks, separators and `""` in it. */
internal fun readRows(csv: String, separator: Char): List<List<String>> {
    val rows = ArrayList<List<String>>()
    var row = ArrayList<String>()
    var at = 0
    while (at < csv.length) {
        val cell = StringBuilder()
        if (csv[at] == '"') {
            while (true) {
                val end = csv.indexOf('"', at + 1)
                cell.append(csv, at + 1, if (end < 0) csv.length else end)
                at = if (end < 0) csv.length else end + 1
                if (csv.getOrNull(at) != '"') break
                cell.append('"')
            }
        }
        val start = at
        while (at < csv.length && csv[at] != separator && csv[at] != '\n' && csv[at] != '\r') at++
        row += cell.append(csv, start, at).trim().toString()
        if (csv.getOrNull(at) == separator) {
            at++
            // (a separator at the very end has an empty cell after it)
            if (at == csv.length) row += ""
            continue
        }
        if (csv.startsWith("\r\n", at)) at++
        at++
        rows += row
        row = ArrayList()
    }
    if (row.isNotEmpty()) rows += row
    return rows
}

private enum class Column(pattern: String) {
    LAT("^(?:(?:gps|geo)[ _]?)?(?:lat|latitud|latitude|latitudine|breite|breitengrad|breedtegraad|enlem|y)$"),
    LON("^(?:(?:gps|geo)[ _]?)?(?:lon|lng|long|longitud|longitude|longitudine|länge|längengrad|lengtegraad|boylam|x)$"),

    /** Both in one: "50.94, 6.96", or Google My Maps' "POINT (6.96 50.94)". */
    BOTH("^(?:wkt|coord|koord|coörd|latlng|lat, ?lon|gps)"),
    LINK("^url$"),
    NAME("^(?:name|title|titel|titre|naam|nom|label|bezeichnung|isim|ad)$"),
    ADDRESS("^(?:address|adress|adres|anschrift)"),
    NOTE("^(?:note|notiz|notit|description|beschr|omschr|comment|kommentar|açıklama)"),
    // (not the number of a list, or of a property's listing)
    LIST("^(?!listing|.*id$)(?:list|folder|ordner|group|gruppe|collection|map$|dossier)"),
    ;

    /** What a column is called, in English and the languages of the apps. */
    val called = Regex(pattern, RegexOption.IGNORE_CASE)
}

/** The rows below the header, and where its columns are. */
private class Table(val rows: List<List<String>>, val columns: Map<Column, Int>)

/** So many lines may stand above the header: Google writes a list's description there. */
private const val MAX_HEADER_LINE = 200
private val QUOTED_OR_PARENTHESIZED = Regex("\"[^\"]*\"|\\([^()]*\\)")

private fun findTable(csv: String): Table? {
    var from = 0
    var line = 0
    while (from < csv.length && line++ < MAX_HEADER_LINE) {
        val end = csv.indexOfAny(charArrayOf('\n', '\r'), from).let { if (it < 0) csv.length else it }
        // "WKT;Name" also matches as one WKT column. Try separators in header order,
        // ignoring quoted cells and hints like "(lat, lon)". Keep single-column files.
        val headerLine = csv.substring(from, end)
        val separators = headerLine.replace(QUOTED_OR_PARENTHESIZED, "").filter { it in ",;\t" }
        for (separator in separators.ifEmpty { "," }.toSet()) {
            val header = readRows(headerLine, separator).firstOrNull().orEmpty()
            val columns = HashMap<Column, Int>()
            for ((i, cell) in header.withIndex()) for (c in Column.entries) if (c.called.containsMatchIn(cell)) columns.putIfAbsent(c, i)
            val located = (Column.LAT in columns && Column.LON in columns) || Column.BOTH in columns
            if (located || (Column.LINK in columns && Column.NAME in columns)) return Table(readRows(csv.substring(from), separator).drop(1), columns)
        }
        from = if (csv.startsWith("\r\n", end)) end + 2 else end + 1
    }
    return linkTable(csv)
}

/** Takeout's columns under a header in a language not known here: found by the links in them. */
private fun linkTable(csv: String): Table? {
    val rows = readRows(csv, ',')
    val first = rows.indexOfFirst { row -> row.any(::isMapsLink) }
    if (first < 0) return null
    val link = rows[first].indexOfFirst(::isMapsLink)
    if (link == 0) return null
    val columns = mapOf(Column.NAME to 0, Column.LINK to link) + if (link > 1) mapOf(Column.NOTE to 1) else emptyMap()
    return Table(rows.drop(first), columns)
}

private val DECIMAL_COMMA = Regex("^[^.,]*,[^.,]*$")
private val WKT_POINT = Regex("^POINT ?Z? ?\\(\\s*(\\S+)\\s+([^\\s)]+)", RegexOption.IGNORE_CASE)
private val WKT_SHAPE = Regex("^(?:LINESTRING|POLYGON|MULTI)", RegexOption.IGNORE_CASE)
private val PAIR = Regex(", |,|\\s+")

/** "50.94", and "50,94" as a spreadsheet writes it in most of Europe. */
private fun coordinate(cell: String): Double? = number(if (DECIMAL_COMMA.matches(cell)) cell.replace(',', '.') else cell)

private fun coordinates(cell: String): LngLat? {
    WKT_POINT.find(cell)?.let { return validLngLat(number(it.groupValues[1]), number(it.groupValues[2])) }
    val parts = if (';' in cell) cell.split(";") else cell.split(PAIR)
    return if (parts.size == 2) validLngLat(coordinate(parts[1]), coordinate(parts[0])) else null
}

/** Whether text begins like a table of places (`readCsv` reads it). */
internal fun isPlacesCsv(head: String): Boolean = findTable(head) != null

/**
 * A CSV file: a list of Google Takeout (title, note and a link), or a table with coordinates.
 * `title`: the list its places go on, unless it has a column for that.
 */
internal fun readCsv(csv: String, title: String): Contents {
    val table = findTable(csv) ?: return Contents()
    var shapes = false
    val columns = table.columns
    val located = Column.LAT in columns || Column.BOTH in columns
    val known = columns.values.toSet()
    val items = table.rows.mapNotNull { row ->
        fun cell(c: Column): String = columns[c]?.let(row::getOrNull).orEmpty()
        val link = cell(Column.LINK)
        when {
            !located -> {
                // films, products and web pages are saved on the same lists
                if (!isMapsLink(link)) return@mapNotNull null
                // (every column named like a note: Google has "Note", "Tags" and "Comment")
                val rest = row.filterIndexed { i, _ -> i > (columns[Column.LINK] ?: 0) && i !in known }.map { it.replace(";", ", ") }
                googleItem(link, cell(Column.NAME), note = noteFrom(cell(Column.NOTE), *rest.toTypedArray()), list = title)
            }
            WKT_SHAPE.containsMatchIn(cell(Column.BOTH)) -> {
                shapes = true
                null
            }
            else -> makeItem(
                cell(Column.NAME),
                validLngLat(coordinate(cell(Column.LON)), coordinate(cell(Column.LAT))) ?: coordinates(cell(Column.BOTH)),
                address = cell(Column.ADDRESS),
                note = cell(Column.NOTE),
                lists = listOf(cell(Column.LIST).ifEmpty { title }),
            )
        }
    }
    return Contents(items, shapes)
}
