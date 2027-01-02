package org.openwebmap.app.core.model

/*
 * Filters for the charging list, read from the OSM tags of each station. A port of the web
 * app's charging/filters.ts.
 */

enum class ChargerFilter { TYPE2, CCS, CHADEMO, FAST }

const val FAST_CHARGING_KW = 50.0

private val PLUG_TAGS = mapOf(
    ChargerFilter.TYPE2 to listOf("socket:type2", "socket:type2_cable"),
    ChargerFilter.CCS to listOf("socket:type2_combo"),
    ChargerFilter.CHADEMO to listOf("socket:chademo"),
)

private fun hasSocket(value: String?) = value != null && value != "no" && value != "0"

/** Android Auto: bicycle charging alone does not imply car charging. Keep shared sites and
 * stations where OSM says nothing about the vehicle. */
fun isCarCharger(tags: Map<String, String>): Boolean = when (tags["motorcar"]) {
    "no" -> false
    "yes" -> true
    else -> tags["bicycle"] != "yes" || PLUG_TAGS.values.any { keys -> keys.any { hasSocket(tags[it]) } }
}

private val KW = Regex("(\\d+(?:[.,]\\d+)?)\\s*(kw|w)?\\s*$", RegexOption.IGNORE_CASE)

/** "50 kW", "22kW", "150" → kW; "3 x 22 kW" counts per plug. */
private fun kilowatts(value: String): Double {
    var best = 0.0
    for (part in value.split(";")) {
        val m = KW.find(part.trim()) ?: continue
        val n = m.groupValues[1].replace(',', '.').toDoubleOrNull() ?: continue
        best = maxOf(best, if (m.groupValues[2].lowercase() == "w") n / 1000 else n)
    }
    return best
}

private val SOCKET_OUTPUT = Regex("^socket:[^:]+:output$")

fun maxPowerKw(tags: Map<String, String>): Double {
    var best = 0.0
    for ((key, value) in tags) {
        if (key == "charging_station:output" || SOCKET_OUTPUT.matches(key)) best = maxOf(best, kilowatts(value))
    }
    return best
}

private fun isDcPlug(tags: Map<String, String>) = hasSocket(tags["socket:type2_combo"]) || hasSocket(tags["socket:chademo"])

/** Whether a station's tags say anything about this filter at all. */
fun hasChargerData(tags: Map<String, String>, filter: ChargerFilter): Boolean =
    if (filter == ChargerFilter.FAST) maxPowerKw(tags) > 0 || isDcPlug(tags) else PLUG_TAGS.getValue(filter).any { tags[it] != null }

/**
 * Fast: at least 50 kW where the power is tagged; without a power tag, a DC plug (CCS,
 * CHAdeMO) counts as fast. Few stations in OSM state their power.
 */
fun isFastCharger(tags: Map<String, String>): Boolean {
    val kw = maxPowerKw(tags)
    return if (kw > 0) kw >= FAST_CHARGING_KW else isDcPlug(tags)
}

/**
 * Any of the chosen plugs, and fast charging if asked for. Stations that don't state their
 * plugs or power are hidden while such a filter is on.
 */
fun matchesCharger(tags: Map<String, String>, filters: Set<ChargerFilter>): Boolean {
    if (filters.isEmpty()) return true
    if (tags.isEmpty()) return false
    val fast = ChargerFilter.FAST in filters
    if (fast && !isFastCharger(tags)) return false
    val plugs = listOf(ChargerFilter.TYPE2, ChargerFilter.CCS, ChargerFilter.CHADEMO).filter { it in filters }
    if (plugs.isEmpty()) return true
    return plugs.any { plug ->
        PLUG_TAGS.getValue(plug).any { key ->
            hasSocket(tags[key]) && (!fast || isFastSocket(tags, key, plug))
        }
    }
}

// Prefer this socket's output to the station's rating.
private fun isFastSocket(tags: Map<String, String>, key: String, plug: ChargerFilter): Boolean {
    val kw = kilowatts(tags["$key:output"].orEmpty()).takeIf { it > 0 }
        ?: kilowatts(tags["charging_station:output"].orEmpty())
    return if (kw > 0) kw >= FAST_CHARGING_KW else plug != ChargerFilter.TYPE2
}
