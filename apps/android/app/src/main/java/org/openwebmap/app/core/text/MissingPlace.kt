package org.openwebmap.app.core.text

import org.openwebmap.app.core.api.parseMenuLink

/*
 * "Add a missing place": what the user tells about a shop, practice or café the map lacks,
 * and the OpenStreetMap note made of it (ADR 0006). A port of the web app's ui/missingPlace.ts
 * (the kinds are copied from there: keep both in step). The note suggests the tags, so a mapper
 * who knows the spot can add the place without looking anything up.
 */

enum class KindGroup { SHOP, HEALTH, FOOD, OTHER }

/** [tags]: what a mapper would set (OSM wiki); none for "something else". */
data class MissingKind(val id: String, val group: KindGroup, val tags: List<Pair<String, String>>, val label: Map<String, String>) {
    fun name(language: String): String = labelIn(language, label, "missingKind.$id")
}

private fun kind(id: String, group: KindGroup, vararg tags: Pair<String, String>, en: String, de: String, nl: String, fr: String) =
    MissingKind(id, group, tags.toList(), mapOf("en" to en, "de" to de, "nl" to nl, "fr" to fr))

/** Common kinds of places people miss, in the order of the picker. */
val MISSING_KINDS: List<MissingKind> = listOf(
    kind("supermarket", KindGroup.SHOP, "shop" to "supermarket", en = "Supermarket", de = "Supermarkt", nl = "Supermarkt", fr = "Supermarché"),
    kind("bakery", KindGroup.SHOP, "shop" to "bakery", en = "Bakery", de = "Bäckerei", nl = "Bakkerij", fr = "Boulangerie"),
    kind("butcher", KindGroup.SHOP, "shop" to "butcher", en = "Butcher", de = "Metzgerei", nl = "Slagerij", fr = "Boucherie"),
    kind("kiosk", KindGroup.SHOP, "shop" to "kiosk", en = "Kiosk", de = "Kiosk", nl = "Kiosk", fr = "Kiosque"),
    kind("clothes", KindGroup.SHOP, "shop" to "clothes", en = "Clothes shop", de = "Bekleidungsgeschäft", nl = "Kledingwinkel", fr = "Magasin de vêtements"),
    kind("hairdresser", KindGroup.SHOP, "shop" to "hairdresser", en = "Hairdresser", de = "Friseur", nl = "Kapper", fr = "Coiffeur"),
    kind("beauty", KindGroup.SHOP, "shop" to "beauty", en = "Beauty salon", de = "Kosmetikstudio", nl = "Schoonheidssalon", fr = "Institut de beauté"),
    kind("florist", KindGroup.SHOP, "shop" to "florist", en = "Florist", de = "Blumenladen", nl = "Bloemist", fr = "Fleuriste"),
    kind("optician", KindGroup.SHOP, "shop" to "optician", en = "Optician", de = "Optiker", nl = "Opticien", fr = "Opticien"),
    kind("electronics", KindGroup.SHOP, "shop" to "electronics", en = "Electronics shop", de = "Elektronikgeschäft", nl = "Elektronicawinkel", fr = "Magasin d'électronique"),
    kind("car_repair", KindGroup.SHOP, "shop" to "car_repair", en = "Car repair", de = "Autowerkstatt", nl = "Garage", fr = "Garage automobile"),
    kind("shop", KindGroup.SHOP, "shop" to "yes", en = "Other shop", de = "Anderes Geschäft", nl = "Andere winkel", fr = "Autre magasin"),
    kind("doctor", KindGroup.HEALTH, "amenity" to "doctors", "healthcare" to "doctor", en = "Doctor's practice", de = "Arztpraxis", nl = "Huisartsenpraktijk", fr = "Cabinet médical"),
    kind("dentist", KindGroup.HEALTH, "amenity" to "dentist", "healthcare" to "dentist", en = "Dentist", de = "Zahnarzt", nl = "Tandarts", fr = "Dentiste"),
    kind("physiotherapist", KindGroup.HEALTH, "healthcare" to "physiotherapist", en = "Physiotherapist", de = "Physiotherapie", nl = "Fysiotherapeut", fr = "Kinésithérapeute"),
    kind("psychotherapist", KindGroup.HEALTH, "healthcare" to "psychotherapist", en = "Psychotherapist", de = "Psychotherapie", nl = "Psychotherapeut", fr = "Psychothérapeute"),
    kind("pharmacy", KindGroup.HEALTH, "amenity" to "pharmacy", "healthcare" to "pharmacy", en = "Pharmacy", de = "Apotheke", nl = "Apotheek", fr = "Pharmacie"),
    kind("veterinary", KindGroup.HEALTH, "amenity" to "veterinary", en = "Veterinarian", de = "Tierarzt", nl = "Dierenarts", fr = "Vétérinaire"),
    kind("restaurant", KindGroup.FOOD, "amenity" to "restaurant", en = "Restaurant", de = "Restaurant", nl = "Restaurant", fr = "Restaurant"),
    kind("cafe", KindGroup.FOOD, "amenity" to "cafe", en = "Café", de = "Café", nl = "Café", fr = "Café"),
    kind("fast_food", KindGroup.FOOD, "amenity" to "fast_food", en = "Fast food", de = "Imbiss", nl = "Snackbar", fr = "Restauration rapide"),
    kind("bar", KindGroup.FOOD, "amenity" to "bar", en = "Bar or pub", de = "Bar oder Kneipe", nl = "Bar of kroeg", fr = "Bar"),
    kind("ice_cream", KindGroup.FOOD, "amenity" to "ice_cream", en = "Ice cream", de = "Eisdiele", nl = "IJssalon", fr = "Glacier"),
    kind("office", KindGroup.OTHER, "office" to "yes", en = "Office or company", de = "Büro oder Firma", nl = "Kantoor of bedrijf", fr = "Bureau ou entreprise"),
    kind("fitness", KindGroup.OTHER, "leisure" to "fitness_centre", en = "Gym", de = "Fitnessstudio", nl = "Sportschool", fr = "Salle de sport"),
    kind("other", KindGroup.OTHER, en = "Something else", de = "Etwas anderes", nl = "Iets anders", fr = "Autre chose"),
)

/** The longest each field takes: together they stay under the service's 1000 characters. */
object MissingMax {
    const val NAME = 80
    const val HOURS = 100
    const val WEBSITE = 150
    const val PHONE = 30
    const val NOTE = 300
}

data class MissingPlace(
    val name: String,
    val kind: MissingKind?,
    val hours: String = "",
    /** Hours from the picker, beside the words or instead of them. */
    val picked: NoteHours? = null,
    val website: String = "",
    val phone: String = "",
    val note: String = "",
)

/** The words around the user's, in their language. */
data class MissingNoteLabels(val title: String, val kind: String, val hours: String, val unknown: String, val tags: String)

enum class MissingProblem { NAME, KIND, NOTE, WEBSITE, PHONE }

/** One line: what is typed into a field goes on one line of the note (a tag is one line). */
private fun line(text: String): String = text.replace(Regex("\\s+"), " ").trim()

/** A phone number as typed, else null: digits with the usual separators, at least five. */
fun parsePhone(input: String): String? {
    val value = line(input)
    if (value.isEmpty() || value.length > MissingMax.PHONE) return null
    if (!Regex("^\\+?[\\d ()./-]+$").matches(value)) return null
    return value.takeIf { v -> v.count { it.isDigit() } >= 5 }
}

/** A website as typed (with or without https://), else null. */
fun parseWebsite(input: String): String? = parseMenuLink(line(input))?.takeIf {
    // a name or password before the host (an e-mail address typed here becomes one): never in
    // a public note
    it.length <= MissingMax.WEBSITE && !Regex("^https?://[^/?#]*@", RegexOption.IGNORE_CASE).containsMatchIn(it)
}

/** Why the form can't be sent yet, or null. */
fun missingPlaceProblem(place: MissingPlace): MissingProblem? {
    val kind = place.kind
    return when {
        line(place.name).length < 2 -> MissingProblem.NAME
        kind == null -> MissingProblem.KIND
        // "something else" needs a word on what it is
        kind.tags.isEmpty() && line(place.note).length < 3 -> MissingProblem.NOTE
        line(place.website).isNotEmpty() && parseWebsite(place.website) == null -> MissingProblem.WEBSITE
        line(place.phone).isNotEmpty() && parsePhone(place.phone) == null -> MissingProblem.PHONE
        else -> null
    }
}

/**
 * The note: what the user said, in their words and language (a local mapper reads it), then
 * the tags it suggests, one per line as an editor's text view takes them. Typed opening hours stay
 * words ("Mo–Fr 8–18 Uhr" isn't the tag's syntax, a mapper writes that), picked ones are a tag.
 */
fun missingPlaceNoteText(place: MissingPlace, kind: MissingKind, labels: MissingNoteLabels, language: String): String {
    val name = line(place.name).take(MissingMax.NAME)
    val hours = line(place.hours).take(MissingMax.HOURS)
    val note = place.note.trim().take(MissingMax.NOTE)
    val website = parseWebsite(place.website)
    val phone = parsePhone(place.phone)
    val told = listOfNotNull(
        "${labels.title}: $name",
        if (kind.tags.isNotEmpty()) "${labels.kind}: ${kind.name(language)}" else null,
        if (hours.isNotEmpty()) "${labels.hours}: $hours" else null,
        place.picked?.unknown?.ifEmpty { null }?.let { "${labels.unknown}: $it" },
        note.ifEmpty { null },
    )
    val tags = listOfNotNull(
        "name=$name",
        *kind.tags.map { (k, v) -> "$k=$v" }.toTypedArray(),
        website?.let { "website=$it" },
        phone?.let { "phone=$it" },
        place.picked?.let { "opening_hours=${it.value}" },
    )
    return (told + "" + "${labels.tags}:" + tags).joinToString("\n")
}
