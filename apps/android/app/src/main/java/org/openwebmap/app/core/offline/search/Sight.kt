package org.openwebmap.app.core.offline.search

/** Port of engine/crates/owm-search/src/sight.rs. A sight named with its town. */
internal class Sight private constructor(val name: String, val town: String) {
    companion object {
        private val nouns = listOf("castle", "tv tower", "television tower")

        fun read(norm: String): Sight? {
            val of = norm.lastIndexOf(" of ")
            val sight = if (of >= 0) {
                Sight(norm.substring(0, of), norm.substring(of + 4))
            } else {
                nouns.firstNotNullOfOrNull { name ->
                    when {
                        norm.endsWith(" $name") -> Sight(name, norm.dropLast(name.length + 1))
                        norm.startsWith("$name ") -> Sight(name, norm.drop(name.length + 1))
                        else -> null
                    }
                } ?: return null
            }
            return sight.takeIf { it.name.codePointCount(0, it.name.length) >= 3 && it.town.codePointCount(0, it.town.length) >= 3 }
        }
    }

    val translations = when (name) {
        "castle" -> listOf("burg", "schloss", "chateau", "kasteel")
        "tv tower", "television tower" -> listOf("fernsehturm", "televisietoren")
        else -> emptyList()
    }

    fun called(k: String, v: String, names: Map<String, String>): Boolean {
        val sight = when (k) {
            "historic" -> true
            "tourism" -> v in listOf("attraction", "museum", "gallery", "artwork")
            "man_made" -> v == "tower" || v == "communications_tower"
            "building" -> v in listOf("castle", "tower", "church", "cathedral")
            "amenity" -> v == "townhall" || v == "place_of_worship"
            else -> false
        }
        return sight && names.any { (lang, text) ->
            if (lang != "default" && lang.length != 2) return@any false
            val title = normPhrase(text)
            if (title == name) return@any true
            val noun = when {
                title.startsWith("$town ") -> title.drop(town.length + 1)
                title.endsWith(" $town") -> title.dropLast(town.length + 1)
                else -> return@any false
            }
            noun == name || noun in translations ||
                name == "castle" && (noun == "chateau de" || noun == "chateau d" || noun == "kasteel van")
        }
    }
}
