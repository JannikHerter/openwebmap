package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place

data class VisitSurvey(val averageMinutes: Int, val year: Int, val source: CardSource)

/** Zoo and Tierpark Berlin's 2024 exit survey reported the same mean for each zoo (docs/data-sources/places.md). */
fun visitSurvey(place: Place): VisitSurvey? {
    if (place.category != "tourism=zoo") return null
    val zoo = when (place.tags["wikidata"]) {
        "Q154828" -> "Zoo Berlin"
        "Q702771" -> "Tierpark Berlin"
        else -> return null
    }
    val report = "https://www.zoo-berlin.de/fileadmin/zoo-berlin/downloads/Investor_Relations/Geschaeftsberichte/ZOO-TIERPARK-Jahresbericht2024.pdf#page=68"
    return VisitSurvey(220, 2024, CardSource(zoo, report))
}
