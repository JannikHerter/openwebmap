package org.openwebmap.app.core.importer

/*
 * Reads XML tag by tag, for files of other apps (Gpx.kt, Kml.kt), a port of the web app's
 * importer/xml.ts. Not Android's XmlPullParser: it refuses a whole file for one unescaped "&", and
 * both apps have to read the same files the same way. Nothing in a file is ever fetched or
 * expanded: a DOCTYPE and its entities are skipped.
 *
 * No regular expression for a tag or a number: on Android each one is a call into native code, and a
 * recording of 100,000 points needs seven a point. It took over 10 seconds.
 */

internal interface XmlReader {
    /** An element starts. `attr` gives an attribute's text. */
    fun open(name: String, attr: (String) -> String?, parent: String) {}

    /** An element ends. `text` is what stands directly in it. */
    fun close(name: String, text: String, parent: String) {}
}

/** Deeper than any real file: a crafted one can't make us search an endless pile of open tags. */
private const val MAX_DEPTH = 100

/** The name without its namespace's prefix: "gpx:wpt" → "wpt". */
internal fun localName(name: String) = name.substring(name.indexOf(':') + 1)

private class Element(val name: String) {
    val text = StringBuilder()
}

/** Returns whether the file is whole: one that ends in the middle leaves tags open. */
internal fun readXml(xml: String, reader: XmlReader): Boolean {
    val open = ArrayList<Element>()
    fun close() {
        val done = open.removeAt(open.lastIndex)
        reader.close(done.name, done.text.trim().toString(), open.lastOrNull()?.name.orEmpty())
    }
    var at = 0
    while (at < xml.length) {
        val tag = xml.indexOf('<', at)
        if (tag < 0) break
        val top = open.lastOrNull()
        if (top != null && tag > at) top.text.append(unescapeXml(xml.substring(at, tag)))
        if (xml.startsWith("<![CDATA[", tag)) {
            val end = xml.indexOf("]]>", tag)
            top?.text?.append(xml, tag + 9, if (end < 0) xml.length else end)
            if (end < 0) break
            at = end + 3
            continue
        }
        val comment = xml.startsWith("<!--", tag)
        val end = if (comment) xml.indexOf("-->", tag) else tagEnd(xml, tag + 1)
        if (end < 0) break
        if (comment) {
            at = end + 3
            continue
        }
        at = end + 1
        val body = xml.substring(tag + 1, end)
        if (body.startsWith("!") || body.startsWith("?")) continue
        if (body.startsWith("/")) {
            val name = body.substring(1).trim()
            // (a tag that was never closed ends with the one around it)
            if (open.any { it.name == name }) {
                while (open.last().name != name) close()
                close()
            }
            continue
        }
        val name = body.takeWhile { !it.isWhitespace() && it != '/' }.ifEmpty { null } ?: continue
        require(open.size < MAX_DEPTH) { "XML: too deep" }
        reader.open(name, { attributeOf(body, it) }, top?.name.orEmpty())
        open += Element(name)
        if (body.endsWith("/")) close()
    }
    return open.isEmpty()
}

/** The ">" that ends a tag: not one in an attribute. */
private fun tagEnd(xml: String, from: Int): Int {
    var quote = '\u0000'
    for (i in from until xml.length) {
        val c = xml[i]
        when {
            quote != '\u0000' -> if (c == quote) quote = '\u0000'
            c == '>' -> return i
            c == '"' || c == '\'' -> quote = c
        }
    }
    return -1
}

/** The text of an attribute: ` name = "…"` or `'…'`, whatever case the name has. */
private fun attributeOf(tag: String, name: String): String? {
    fun afterSpace(from: Int): Int {
        var i = from
        while (i < tag.length && tag[i].isWhitespace()) i++
        return i
    }
    var at = tag.indexOf(name, 1, ignoreCase = true)
    while (at > 0) {
        val equals = afterSpace(at + name.length)
        if (tag[at - 1].isWhitespace() && tag.getOrNull(equals) == '=') {
            val start = afterSpace(equals + 1)
            val quote = tag.getOrNull(start)
            val end = if (quote == '"' || quote == '\'') tag.indexOf(quote, start + 1) else -1
            if (end >= 0) return unescapeXml(tag.substring(start + 1, end))
        }
        at = tag.indexOf(name, at + 1, ignoreCase = true)
    }
    return null
}

private val ENTITIES = mapOf("lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "amp" to "&", "nbsp" to " ")
private val ENTITY = Regex("&(?:#(\\d{1,7})|#x([\\da-f]{1,6})|(\\w{1,8}));", RegexOption.IGNORE_CASE)

/** `&amp;`, `&#252;` and `&#xfc;` as the characters they stand for; what isn't one stays. */
internal fun unescapeXml(text: String): String {
    if ('&' !in text) return text
    return ENTITY.replace(text) { m ->
        val name = m.groups[3]?.value
        if (name != null) return@replace ENTITIES[name.lowercase()] ?: m.value
        val code = m.groups[1]?.value?.toInt() ?: m.groupValues[2].toInt(16)
        if (code in 1..0x10FFFF) String(Character.toChars(code)) else ""
    }
}

private val MARKUP = Regex("[<&]")
private val NO_TEXT = Regex("<(script|style)\\b[\\s\\S]*?(?:</\\1>|\\z)", RegexOption.IGNORE_CASE)
private val LINE_END = Regex("<(?:br|/p|/div|/li|/tr|/h\\d)\\b[^<>]*>", RegexOption.IGNORE_CASE)
private val TAG = Regex("</?[a-z][^<>]*>", RegexOption.IGNORE_CASE)
private val SPACES = Regex("[^\\S\\n]+")
private val AROUND_BREAK = Regex(" ?\\n ?")
private val BREAKS = Regex("\\n{3,}")

/** The text of HTML, as Google My Maps and others write descriptions. */
internal fun plainText(html: String): String {
    if (!MARKUP.containsMatchIn(html)) return html
    val lines = html.replace(NO_TEXT, "").replace(LINE_END, "\n").replace(TAG, "")
    return unescapeXml(lines).replace(SPACES, " ").replace(AROUND_BREAK, "\n").replace(BREAKS, "\n\n").trim()
}
