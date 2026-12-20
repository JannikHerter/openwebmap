package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place
import java.time.LocalDate

/** Wikivoyage's estimate for a complete meal for one. The date belongs to the individual listing. */
data class MealPrice(val name: String, val euros: IntRange, val checked: LocalDate, val revision: Int) {
    val sourceUrl get() = "https://en.wikivoyage.org/wiki/Special:PermanentLink/$revision#Eat"
}

/**
 * Ranges and check dates adapted from English Wikivoyage contributors (CC BY-SA 4.0).
 * Each revision links to the contributing article. Matching and refresh: docs/data-sources/places.md.
 */
private val prices = mapOf(
    "node/6710910567" to MealPrice("China Star", 15..25, LocalDate.parse("2025-05-30"), 5461330),
    "node/370852067" to MealPrice("Knödelwirtschaft Nord", 15..20, LocalDate.parse("2025-06-16"), 5450994),
    "way/249209514" to MealPrice("Nees", 20..30, LocalDate.parse("2026-04-13"), 5461871),
    "node/429196023" to MealPrice("Natusch", 20..60, LocalDate.parse("2026-04-15"), 5395859),
    "node/11975076598" to MealPrice("Eatrenalin", 255..445, LocalDate.parse("2026-06-30"), 5406108),
    "node/2362862727" to MealPrice("Captain's Finest", 30..65, LocalDate.parse("2025-06-05"), 5406108),
    "node/7232228596" to MealPrice("Tante Giulia", 20..30, LocalDate.parse("2026-08-28"), 5403476),
    "node/1989890233" to MealPrice("Palermo", 20..30, LocalDate.parse("2025-05-13"), 5436606),
    "node/409812366" to MealPrice("Zum Kranz", 25..45, LocalDate.parse("2026-04-02"), 5353277),
    "node/3740186649" to MealPrice("Brauhaus Lasser, Biergarten", 12..40, LocalDate.parse("2026-04-02"), 5353277),
    "way/370350941" to MealPrice("Brauhaus LASSER, Biergarten", 12..40, LocalDate.parse("2026-04-02"), 5353277),
    "node/1783242596" to MealPrice("Ristorante della Bona", 20..50, LocalDate.parse("2026-04-25"), 5430805),
    "node/1855614678" to MealPrice("La Torre da Angelo / Turm 33", 20..30, LocalDate.parse("2026-04-25"), 5430805),
    "node/925348358" to MealPrice("Maffenbeier", 20..30, LocalDate.parse("2026-04-25"), 5430805),
    "node/1633040444" to MealPrice("Landgasthof Seehaus", 15..30, LocalDate.parse("2026-04-04"), 5414335),
    "node/300501024" to MealPrice("Frisch's Arlinger Restaurant", 15..35, LocalDate.parse("2026-04-04"), 5414335),
    "node/3556986055" to MealPrice("Sternbräu", 20..30, LocalDate.parse("2026-09-11"), 5431972),
    "node/477935381" to MealPrice("Alte Zunft", 20..30, LocalDate.parse("2026-04-01"), 5352355),
    "node/2133006359" to MealPrice("Stumm's Brauhaus", 20..40, LocalDate.parse("2026-04-26"), 5431289),
    "node/4161932394" to MealPrice("Grüner Baum", 20..40, LocalDate.parse("2026-04-26"), 5431289),
)

/** A new tenant can inherit the same OSM object. Never transfer the old price to another name. */
fun mealPrice(place: Place, today: LocalDate? = null): MealPrice? {
    // The same restaurant may be returned as a hotel or brewery in a search by name.
    if (place.osmId == null) return null
    val price = prices["${place.osmType}/${place.osmId}"] ?: return null
    return price.takeIf { it.name == place.name && (today ?: LocalDate.now()) in it.checked..it.checked.plusYears(2) }
}
