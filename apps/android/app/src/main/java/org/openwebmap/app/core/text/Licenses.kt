package org.openwebmap.app.core.text

/**
 * Licence names in attribution lines, and the licence texts they stand for (a port of
 * packages/shared/src/licenses.ts). CC BY asks whoever shares the material to name the licence
 * and give its URI or a link to it (CC BY 4.0 §3(a)(1)(C)), and Datenlizenz Deutschland asks for
 * a reference to its text. The URLs come only from this table, never from the text.
 */
sealed interface LicensePart {
    data class Plain(val text: String) : LicensePart

    /** A licence name as it is written in the text, and its licence's URL. */
    data class Licence(val text: String, val url: String) : LicensePart
}

private const val CC = "https://creativecommons.org"

/** Countries of the ported CC licences (versions before 4.0) our photos carry, and "igo" (intergovernmental organisations). */
private val PORTS = setOf("at", "be", "ch", "de", "es", "fr", "it", "lu", "nl", "pl", "igo")

private val I = setOf(RegexOption.IGNORE_CASE)

private val PATTERNS: List<Pair<Regex, (MatchResult) -> LicensePart.Licence>> = listOf(
    // CC BY 4.0, CC BY-SA 3.0 de, CC-BY 4.0 (the free ones: we don't show NC or ND material)
    Regex("""\bCC[ -]BY(-SA)?[ -](1\.0|2\.0|2\.5|3\.0|4\.0)(?: ([a-z]{2}|igo)(?![\w-]))?(?![\w.])""", I) to { m ->
        val (sa, version, port) = m.destructured
        // ported licences exist before 4.0; anything else after the version isn't part of it
        val ported = port.lowercase().takeIf { it in PORTS && version != "4.0" }
        val text = if (ported != null || port.isEmpty()) m.value else m.value.dropLast(port.length + 1)
        LicensePart.Licence(text, "$CC/licenses/by${if (sa.isNotEmpty()) "-sa" else ""}/$version/${ported?.let { "$it/" } ?: ""}")
    },
    // CC0, CC0 1.0, CC 0 1.0
    Regex("""\bCC ?0(?: ?1\.0)?(?![\w.])""", I) to { m -> LicensePart.Licence(m.value, "$CC/publicdomain/zero/1.0/") },
    // dl-de/by-2-0, DL-DE-BY-2.0, Datenlizenz Deutschland – Namensnennung – 2.0
    Regex("""\bdl-de[/-]by-2[-.]0\b|\bDatenlizenz Deutschland[ –-]+Namensnennung[ –-]+(?:Version )?2\.0\b""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.govdata.de/dl-de/by-2-0")
    },
    Regex("""\bdl-de[/-]zero-2[-.]0\b|\bDatenlizenz Deutschland[ –-]+Zero[ –-]+(?:Version )?2\.0\b""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.govdata.de/dl-de/zero-2-0")
    },
    Regex("""\bMaps Data Amsterdam\b""") to { m -> LicensePart.Licence(m.value, "https://maps.amsterdam.nl/open_geodata/terms.php") },
    Regex("""\bFuentes de agua para beber\b""") to { m ->
        LicensePart.Licence(m.value, "https://datos.madrid.es/dataset/300051-0-fuentes/information")
    },
    Regex("""\bAseos públicos fijos con publicidad\b""") to { m ->
        LicensePart.Licence(m.value, "https://datos.madrid.es/dataset/300103-0-aseos-publicos-operativos/information")
    },
    Regex("""Öffentliche WC-Anlagen Graz\b""") to { m -> LicensePart.Licence(m.value, "https://www.data.gv.at/datasets/oeffentliche-wc-anlagen-graz") },
    // the Overture Maps places: Overture's own licence, Foursquare's and the database we derive
    // from OSM's
    Regex("""\bCDLA[ -]Permissive[ -]2\.0\b""", I) to { m -> LicensePart.Licence(m.value, "https://cdla.dev/permissive-2-0/") },
    Regex("""\bApache[ -](?:License[ ,]+(?:Version )?)?2\.0\b""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.apache.org/licenses/LICENSE-2.0")
    },
    // (a sentence may end after it: "under the ODbL.")
    Regex("""\bODbL(?: ?1\.0)?(?!\w|\.\d)""") to { m -> LicensePart.Licence(m.value, "https://opendatacommons.org/licenses/odbl/1-0/") },
    Regex("""\bModellicentie Gratis Hergebruik(?: v?1\.0)?(?![\w.])""", I) to { m ->
        LicensePart.Licence(m.value, "https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0")
    },
    // its first version (JCDecaux's bikes)
    Regex("""\bLicence Ouverte (?:v(?:ersion )?)?1\.0(?![\w.])""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf")
    },
    // the French state's open licence, also "Licence Ouverte / Open Licence version 2.0" (Bison Futé's
    // traffic data, French timetables, IGN's aerial photos, the national address base)
    // (Panoramax writes "etalab-2.0")
    Regex("""\b(?:Licence Ouverte(?: / Open Licence)?(?: (?:v(?:ersion )?)?2\.0)?|etalab-2\.0)(?![\w.])""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf")
    },
    Regex("""\bMIT\b""") to { m -> LicensePart.Licence(m.value, "https://opensource.org/license/mit") },
    Regex("""\bCeCarburant\b""") to { m -> LicensePart.Licence(m.value, "https://cecarburant.ro") },
    Regex("""\bwww\.cyfuel\.online\b""") to { m -> LicensePart.Licence(m.value, "https://www.cyfuel.online/data/prices.json") },
    // the timetables' (scripts/data/transit-feeds.py): the UK's and Norway's
    Regex("""\b(?:OGL 3\.0(?![\w.])|Open Government Licence v3\.0\b)""") to { m -> LicensePart.Licence(m.value, "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/") },
    Regex("""\bNLOD 2\.0(?![\w.])""") to { m -> LicensePart.Licence(m.value, "https://data.norge.no/nlod/en/2.0") },
    // Romania's open licence (its train timetable)
    Regex("""\bOGL-ROU-1\.0(?![\w.])""") to { m -> LicensePart.Licence(m.value, "https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf") },
    // the Estonian land board's (its aerial photos)
    Regex("""\bEstonian open data licence\b""", I) to { m -> LicensePart.Licence(m.value, "https://geoportaal.maaruum.ee/opendata-licence") },
    // the Faroese Environment Agency's (its aerial photos), which ask for a link to them
    Regex("""\bFøroyakort terms\b""", I) to { m ->
        LicensePart.Licence(m.value, "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english")
    },
    Regex("""\bEspoon ortokartta 2024\b""") to { m -> LicensePart.Licence(m.value, "https://www.espoo.fi/fi/paikkatiedon-avoin-data") },
    Regex("""\bTurun ilmakuva 2026 True ortho\b""") to { m -> LicensePart.Licence(m.value, "https://avoindata.suomi.fi/data/fi/apiset/turun-wms-palvelu") },
    Regex("""Drone imagery from Náttúrufræðistofnun – Akureyri""") to { m ->
        LicensePart.Licence(m.value, "https://gatt.natt.is/geonetwork/srv/api/records/f2fd04a5-e4f6-4a98-802b-b3b9077dde43?language=eng")
    },
    Regex("""Drone imagery from Náttúrufræðistofnun – Búðardalur""") to { m ->
        LicensePart.Licence(m.value, "https://gatt.natt.is/geonetwork/srv/api/records/1f72f031-d911-4514-be4f-43522aa1677d?language=eng")
    },
    Regex("""Drone imagery from Náttúrufræðistofnun – Hólmavík""") to { m ->
        LicensePart.Licence(m.value, "https://gatt.natt.is/geonetwork/srv/api/records/e0b4e0b0-7a03-4a52-a336-5f562b725210?language=eng")
    },
    Regex("""Dikeveien, 19 Jul 2026""") to { m ->
        LicensePart.Licence(m.value, "https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028")
    },
    // Croatia asks for a link to the published data as well as its open licence.
    Regex("""\bDOF5 2025/26\b""") to { m -> LicensePart.Licence(m.value, "https://geoportal.dgu.hr/cms/podaci-i-servisi/") },
    // Croatia's address register and orthophotos
    Regex("""\bOtvorena dozvola\b""", I) to { m -> LicensePart.Licence(m.value, "https://data.gov.hr/otvorena-dozvola") },
    // Serbia's and Strætó's in Iceland (their timetables)
    Regex("""\bSODL\b""") to { m -> LicensePart.Licence(m.value, "https://data.gov.rs/sr/terms/") },
    // Madrid's (its timetables)
    Regex("""\bCRTM open data\b""") to { m -> LicensePart.Licence(m.value, "https://www.crtm.es/licencia-de-uso") },
    Regex("""\bKoleje Małopolskie open data\b""") to { m -> LicensePart.Licence(m.value, "https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html") },
    Regex("""\bMZK-Pabianice open data\b""") to { m -> LicensePart.Licence(m.value, "https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/") },
    Regex("""\bZIM Słupsk open data\b""") to { m -> LicensePart.Licence(m.value, "https://zimslupsk.pl/otwarte-dane.html") },
    Regex("""\bMZK Zielona Góra open data\b""") to { m -> LicensePart.Licence(m.value, "https://www.mzk.zgora.pl/dla-deweloperow") },
    Regex("""\bAMB open data\b""") to { m -> LicensePart.Licence(m.value, "https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html") },
    Regex("""\bPOLREGIO open data\b""") to { m -> LicensePart.Licence(m.value, "https://polregio.pl/pl/bip/rozklad-jazdy/") },
    // Warsaw's (its timetables)
    Regex("""\bZTM open data\b""") to { m -> LicensePart.Licence(m.value, "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/") },
    // the French transport authorities' (Paris' timetables)
    Regex("""\bLicence Mobilités(?!\w)""") to { m -> LicensePart.Licence(m.value, "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx") },
    Regex("""\bStrætó open data\b""") to { m -> LicensePart.Licence(m.value, "https://www.straeto.is/en/open-data") },
    // the Italian state's (its fuel prices)
    Regex("""\bIODL 2\.0(?![\w.])""") to { m -> LicensePart.Licence(m.value, "https://www.dati.gov.it/iodl/2.0/") },
    // the Catalan government's (its traffic reports)
    Regex("""\bLlicència oberta d['’]ús d['’]informació [-–] Catalunya\b""", I) to { m ->
        LicensePart.Licence(m.value, "https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies")
    },
    // opendata.swiss's terms (the Swiss charging data, BFE)
    Regex("""\bOpendata BY ASK\b""", I) to { m -> LicensePart.Licence(m.value, "https://opendata.swiss/en/terms-of-use#terms_by_ask") },
    Regex("""\bOpendata BY\b(?! ASK)""", I) to { m -> LicensePart.Licence(m.value, "https://opendata.swiss/en/terms-of-use#terms_by") },
    // not a licence: a dataset whose terms ask for its title linked (BFE)
    Regex("""\bLadestationen für Elektroautos\b""") to { m -> LicensePart.Licence(m.value, "https://opendata.swiss/de/dataset/ladestationen-fuer-elektroautos") },
    // the same for Switzerland's shared bikes and scooters
    Regex("""\bLocations and availability of shared mobility services in real time\b""") to { m -> LicensePart.Licence(m.value, "https://opendata.swiss/en/dataset/standorte-und-verfugbarkeit-von-shared-mobility-angeboten") },
    // not licences: the air and charging networks that ask for a link to the source
    Regex("""Department of Labour Inspection \(Cyprus\)""") to { m -> LicensePart.Licence(m.value, "https://www.data.gov.cy/index.php/el/dataset/trehoyses-metriseis-atmosfairikon-rypon-api") },
    Regex("""Datenquelle: Land Oberösterreich - data\.ooe\.gv\.at""") to { m -> LicensePart.Licence(m.value, "https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29") },
    Regex("""Amt für Umwelt und Energie Basel-Stadt""") to { m -> LicensePart.Licence(m.value, "https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station") },
    Regex("""Miljødirektoratet""") to { m -> LicensePart.Licence(m.value, "https://api-luftmalinger.miljodirektoratet.no/swagger/index.html") },
    Regex("""FMI / mittausverkot""") to { m -> LicensePart.Licence(m.value, "https://www.ilmatieteenlaitos.fi/liite-2") },
    Regex("""zrak\.fhmzbih\.gov\.ba""") to { m -> LicensePart.Licence(m.value, "https://zrak.fhmzbih.gov.ba/") },
    Regex("""\bdigitraffic\.fi\b""") to { m -> LicensePart.Licence(m.value, "https://www.digitraffic.fi/en/") },
    Regex("""\bElektro Ladestandorte Hamburg""") to { m -> LicensePart.Licence(m.value, "https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40") },
    Regex("""\bINDIGO Group\b""") to { m -> LicensePart.Licence(m.value, "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/charging.md#indigo") },
    Regex("""\bBelib’""") to { m -> LicensePart.Licence(m.value, "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/charging.md#belib") },
    Regex("""\bLetEl""") to { m -> LicensePart.Licence(m.value, "https://businessservice.dataudveksler.app.vd.dk/api/Dataset/1314") },
    Regex("""\bev\.vialietuva\.lt\b""") to { m -> LicensePart.Licence(m.value, "https://ev.vialietuva.lt/en/data-provision") },
    // Weather publishers and the terms for their maps.
    Regex("""\balerts\.fmi\.fi\b""") to { m -> LicensePart.Licence(m.value, "https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml") },
    Regex("""\bDHMZ\b""") to { m -> LicensePart.Licence(m.value, "https://meteo.hr/upozorenja/Croatia_Sea_Regions.tar") },
    Regex("""\bopendata\.geo\.meteoromania\.ro\b""") to { m -> LicensePart.Licence(m.value, "https://opendata.geo.meteoromania.ro/catalog/ro.anm.warnings/") },
    Regex("""\bFuente: AEMET\b""") to { m -> LicensePart.Licence(m.value, "https://www.aemet.es/es/nota_legal") },
    // not a licence either: MeteoAlarm's terms ask for this link with its warnings
    Regex("""\bwww\.meteoalarm\.org\b""") to { m -> LicensePart.Licence(m.value, "https://meteoalarm.org/en/live/") },
)

/**
 * The text split into plain text and the licence names in it, each with its licence's URL:
 * "Bundesnetzagentur (CC BY 4.0)" → Plain("Bundesnetzagentur ("), Licence("CC BY 4.0", …), Plain(")").
 * A text without a known licence comes back as one Plain part.
 */
fun licenseParts(text: String): List<LicensePart> {
    val found = PATTERNS
        .flatMap { (re, part) -> re.findAll(text).map { m -> m.range.first to part(m) }.toList() }
        .sortedBy { it.first }
    val parts = mutableListOf<LicensePart>()
    var at = 0
    for ((start, licence) in found) {
        if (start < at) continue
        if (start > at) parts += LicensePart.Plain(text.substring(at, start))
        parts += licence
        at = start + licence.text.length
    }
    if (at < text.length || parts.isEmpty()) parts += LicensePart.Plain(text.substring(at))
    return parts
}
