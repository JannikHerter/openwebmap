package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Test

/** A port of packages/shared/src/licenses.test.ts. */
class LicensesTest {
    private val by4 = "https://creativecommons.org/licenses/by/4.0/"
    private fun plain(text: String) = LicensePart.Plain(text)
    private fun lic(text: String, url: String) = LicensePart.Licence(text, url)
    private fun urls(text: String) = licenseParts(text).filterIsInstance<LicensePart.Licence>().map { it.text to it.url }

    @Test
    fun `links both Madrid registers and their licence`() {
        assertEquals(
            listOf("Fuentes de agua para beber" to "https://datos.madrid.es/dataset/300051-0-fuentes/information", "CC BY 4.0" to by4),
            urls("Ayuntamiento de Madrid (Fuentes de agua para beber, datos filtrados y convertidos, CC BY 4.0) · 2026-12-28"),
        )
        assertEquals(
            listOf("Aseos públicos fijos con publicidad" to "https://datos.madrid.es/dataset/300103-0-aseos-publicos-operativos/information", "CC BY 4.0" to by4),
            urls("Ayuntamiento de Madrid (Aseos públicos fijos con publicidad, datos filtrados y convertidos, CC BY 4.0) · 2026-12-28"),
        )
    }

    @Test
    fun `links air network credits and their licences`() {
        assertEquals(
            listOf(
                "Datenquelle: Land Oberösterreich - data.ooe.gv.at" to "https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29",
                "Amt für Umwelt und Energie Basel-Stadt" to "https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station",
                "Miljødirektoratet" to "https://api-luftmalinger.miljodirektoratet.no/swagger/index.html",
                "NLOD 2.0" to "https://data.norge.no/nlod/en/2.0",
                "FMI / mittausverkot" to "https://www.ilmatieteenlaitos.fi/liite-2",
                "CC BY 4.0" to by4,
                "zrak.fhmzbih.gov.ba" to "https://zrak.fhmzbih.gov.ba/",
            ),
            urls("Datenquelle: Land Oberösterreich - data.ooe.gv.at, Amt für Umwelt und Energie Basel-Stadt, Miljødirektoratet (NLOD 2.0), FMI / mittausverkot (CC BY 4.0), FHMZ (zrak.fhmzbih.gov.ba)"),
        )
    }

    @Test
    fun `links the licence in an attribution line`() {
        assertEquals(
            listOf(plain("Bundesnetzagentur ("), lic("CC BY 4.0", by4), plain(")")),
            licenseParts("Bundesnetzagentur (CC BY 4.0)"),
        )
    }

    @Test
    fun `knows the fuel prices' licences`() {
        assertEquals(listOf("MIT" to "https://opensource.org/license/mit"), urls("Gasvaktin (MIT)"))
        assertEquals(listOf("CeCarburant" to "https://cecarburant.ro", "CC BY 4.0" to by4), urls("CeCarburant (CC BY 4.0)"))
        val etalab = "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf"
        assertEquals(listOf("Licence Ouverte 2.0" to etalab), urls("prix-carburants.gouv.fr (Licence Ouverte 2.0)"))
        assertEquals(listOf("etalab-2.0" to etalab), urls("ign · etalab-2.0"))
        // (an older text)
        val v1 = "https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf"
        assertEquals(listOf("Licence Ouverte 1.0" to v1), urls("JCDecaux (Licence Ouverte 1.0)"))
        assertEquals(listOf("IODL 2.0" to "https://www.dati.gov.it/iodl/2.0/"), urls("Ministero delle Imprese (IODL 2.0)"))
    }

    @Test
    fun `knows Romania's open licence, and doesn't take it for the UK's`() {
        val url = "https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf"
        assertEquals(listOf("OGL-ROU-1.0" to url), urls("Informatică Feroviară (OGL-ROU-1.0)"))
        assertEquals(emptyList<Pair<String, String>>(), urls("OGL-ROU-1.0.1"))
    }

    @Test
    fun `links each of several licences`() {
        assertEquals(
            listOf(
                plain("via MobiData BW ("),
                lic("DL-DE-BY-2.0", "https://www.govdata.de/dl-de/by-2-0"),
                plain(", "),
                lic("CC BY 4.0", by4),
                plain(", "),
                lic("CC0", "https://creativecommons.org/publicdomain/zero/1.0/"),
                plain(")"),
            ),
            licenseParts("via MobiData BW (DL-DE-BY-2.0, CC BY 4.0, CC0)"),
        )
    }

    @Test
    fun `knows the spellings the feeds and Commons use`() {
        assertEquals(listOf("CC BY-SA 3.0 de" to "https://creativecommons.org/licenses/by-sa/3.0/de/"), urls("© Jane · CC BY-SA 3.0 de · Wikimedia Commons"))
        assertEquals(listOf("CC BY-SA 3.0 igo" to "https://creativecommons.org/licenses/by-sa/3.0/igo/"), urls("CC BY-SA 3.0 igo"))
        assertEquals(listOf("CC BY 3.0 IT" to "https://creativecommons.org/licenses/by/3.0/it/"), urls("Tper (CC BY 3.0 IT)"))
        assertEquals(listOf("CC BY-SA 2.5 nl" to "https://creativecommons.org/licenses/by-sa/2.5/nl/"), urls("CC BY-SA 2.5 nl"))
        assertEquals(listOf("CC-BY 4.0" to by4), urls("Creative Commons Namensnennung - 4.0 International (CC-BY 4.0)"))
        assertEquals(listOf("CC 0 1.0" to "https://creativecommons.org/publicdomain/zero/1.0/"), urls("CC 0 1.0"))
        assertEquals(
            listOf(
                "Licence Ouverte 2.0" to "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
                "OGL 3.0" to "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
                "NLOD 2.0" to "https://data.norge.no/nlod/en/2.0",
            ),
            urls("Naolib (Licence Ouverte 2.0) · DfT (OGL 3.0) · Entur (NLOD 2.0)"),
        )
        assertEquals(listOf("dl-de/by-2-0" to "https://www.govdata.de/dl-de/by-2-0"), urls("dl-de/by-2-0"))
        assertEquals("https://www.govdata.de/dl-de/by-2-0", urls("Datenlizenz Deutschland – Namensnennung – 2.0").single().second)
        assertEquals("https://www.govdata.de/dl-de/zero-2-0", urls("dl-de/zero-2-0").single().second)
        assertEquals(
            listOf("Modellicentie Gratis Hergebruik" to "https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0"),
            urls("Mobiliteitsbedrijf Gent (Modellicentie Gratis Hergebruik)"),
        )
        assertEquals(
            listOf(
                "Ladestationen für Elektroautos" to "https://opendata.swiss/de/dataset/ladestationen-fuer-elektroautos",
                "Opendata BY ASK" to "https://opendata.swiss/en/terms-of-use#terms_by_ask",
            ),
            urls("Bundesamt für Energie BFE, \"Ladestationen für Elektroautos\" (Opendata BY ASK)"),
        )
        assertEquals(
            listOf(
                "Locations and availability of shared mobility services in real time" to "https://opendata.swiss/en/dataset/standorte-und-verfugbarkeit-von-shared-mobility-angeboten",
                "Opendata BY" to "https://opendata.swiss/en/terms-of-use#terms_by",
            ),
            urls("Velospot / Swiss Federal Office of Energy, “Locations and availability of shared mobility services in real time” (Opendata BY)"),
        )
        assertEquals(
            listOf("digitraffic.fi" to "https://www.digitraffic.fi/en/", "CC BY 4.0" to "https://creativecommons.org/licenses/by/4.0/"),
            urls("Fintraffic / digitraffic.fi (CC BY 4.0), modified"),
        )
        assertEquals("https://suche.transparenz.hamburg.de/dataset/elektro-ladestandorte-hamburg40", urls("Elektro Ladestandorte Hamburg (dl-de/by-2-0)").first().second)
        assertEquals("https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/", urls("Open Government Licence v3.0.").single().second)
        assertEquals("https://ev.vialietuva.lt/en/data-provision", urls("Via Lietuva / ev.vialietuva.lt (CC BY 4.0), modified").first().second)
    }

    @Test
    fun `links MeteoAlarm's site, as its terms ask`() {
        assertEquals(
            listOf(plain("Please refer to "), lic("www.meteoalarm.org", "https://meteoalarm.org/en/live/"), plain(".")),
            licenseParts("Please refer to www.meteoalarm.org."),
        )
    }

    @Test
    fun `knows the aerial photos' national licences`() {
        assertEquals(
            listOf(
                plain("BD ORTHO® © IGN 2026 ("),
                lic("Licence Ouverte 2.0", "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf"),
                plain(")"),
            ),
            licenseParts("BD ORTHO® © IGN 2026 (Licence Ouverte 2.0)"),
        )
        assertEquals(
            listOf("Estonian open data licence" to "https://geoportaal.maaruum.ee/opendata-licence"),
            urls("Estonian open data licence"),
        )
        assertEquals(
            listOf("Føroyakort terms" to "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english"),
            urls("Umhvørvisstovan: Myndakort, webservice (Føroyakort terms)"),
        )
    }

    @Test
    fun `knows the Catalan government's licence`() {
        val url = "https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies"
        for (name in listOf("Llicència oberta d'ús d'informació - Catalunya", "Llicència oberta d’ús d’informació – Catalunya"))
            assertEquals(listOf(name to url), urls("Servei Català de Trànsit ($name)"))
    }

    @Test
    fun `links the Finnish city surveys and their licence`() {
        assertEquals(
            listOf("Espoon ortokartta 2024" to "https://www.espoo.fi/fi/paikkatiedon-avoin-data", "CC BY 4.0" to by4),
            urls("Espoon ortokartta 2024 (tiled, CC BY 4.0)"),
        )
        assertEquals(
            listOf("Turun ilmakuva 2026 True ortho" to "https://avoindata.suomi.fi/data/fi/apiset/turun-wms-palvelu", "CC BY 4.0" to by4),
            urls("Turun ilmakuva 2026 True ortho (tiled, CC BY 4.0)"),
        )
    }

    @Test
    fun `links each Icelandic drone survey and its licence`() {
        for ((town, record) in listOf(
            "Akureyri" to "f2fd04a5-e4f6-4a98-802b-b3b9077dde43",
            "Búðardalur" to "1f72f031-d911-4514-be4f-43522aa1677d",
            "Hólmavík" to "e0b4e0b0-7a03-4a52-a336-5f562b725210",
        )) {
            val title = "Drone imagery from Náttúrufræðistofnun – $town"
            assertEquals(
                listOf(title to "https://gatt.natt.is/geonetwork/srv/api/records/$record?language=eng", "CC BY 4.0" to by4),
                urls("$title (tiled, CC BY 4.0)"),
            )
        }
    }

    @Test
    fun `links the dated OpenAerialMap record and licence`() {
        val title = "Dikeveien, 19 Jul 2026"
        assertEquals(
            listOf(title to "https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028", "CC BY 4.0" to by4),
            urls("$title · Johannes Andersen, contributors of Open Imagery Network (resampled, CC BY 4.0)"),
        )
    }

    @Test
    fun `links both the Croatian survey and its licence`() {
        assertEquals(
            listOf(
                "DOF5 2025/26" to "https://geoportal.dgu.hr/cms/podaci-i-servisi/",
                "Otvorena dozvola" to "https://data.gov.hr/otvorena-dozvola",
            ),
            urls("Državna geodetska uprava, DOF5 2025/26 (prilagođeno, Otvorena dozvola)"),
        )
    }

    @Test
    fun `knows the address registers' licences`() {
        val ouverte = "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf"
        assertEquals(listOf("Licence Ouverte 2.0" to ouverte), urls("adresse.data.gouv.fr (Licence Ouverte 2.0)"))
        assertEquals(listOf("Licence Ouverte / Open Licence version 2.0" to ouverte), urls("Licence Ouverte / Open Licence version 2.0"))
        assertEquals(listOf("Otvorena dozvola" to "https://data.gov.hr/otvorena-dozvola"), urls("Adrese INSPIRE (Otvorena dozvola)"))
    }

    @Test
    fun `knows the licences of Serbia's, Iceland's, Madrid's and Warsaw's timetables`() {
        assertEquals(listOf("Licence Mobilités" to "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx"), urls("IDFM (Licence Mobilités)"))
        assertEquals(listOf("CRTM open data" to "https://www.crtm.es/licencia-de-uso"), urls("CRTM (CRTM open data)"))
        assertEquals(listOf("Koleje Małopolskie open data" to "https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html"), urls("Koleje Małopolskie open data"))
        assertEquals(listOf("MZK-Pabianice open data" to "https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/"), urls("MZK-Pabianice open data"))
        assertEquals(listOf("ZIM Słupsk open data" to "https://zimslupsk.pl/otwarte-dane.html"), urls("ZIM Słupsk open data"))
        assertEquals(listOf("MZK Zielona Góra open data" to "https://www.mzk.zgora.pl/dla-deweloperow"), urls("MZK Zielona Góra open data"))
        assertEquals(listOf("AMB open data" to "https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html"), urls("AMB (AMB open data)"))
        assertEquals(listOf("POLREGIO open data" to "https://polregio.pl/pl/bip/rozklad-jazdy/"), urls("POLREGIO open data"))
        assertEquals(listOf("ZTM open data" to "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/"), urls("ZTM Warszawa (ZTM open data)"))
        assertEquals(listOf("SODL" to "https://data.gov.rs/sr/terms/"), urls("Grad Beograd (SODL)"))
        assertEquals(listOf("Strætó open data" to "https://www.straeto.is/en/open-data"), urls("ASHB (Strætó open data)"))
    }

    @Test
    fun `knows the Overture places' licences`() {
        val apache = "https://www.apache.org/licenses/LICENSE-2.0"
        assertEquals(
            listOf(plain("Overture Maps Foundation, Foursquare ("), lic("Apache-2.0", apache), plain(")")),
            licenseParts("Overture Maps Foundation, Foursquare (Apache-2.0)"),
        )
        assertEquals(listOf("Apache License, Version 2.0" to apache), urls("Apache License, Version 2.0"))
        assertEquals(listOf("CDLA-Permissive-2.0" to "https://cdla.dev/permissive-2-0/"), urls("CDLA-Permissive-2.0"))
        assertEquals(
            listOf("Licence Ouverte 2.0" to "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf"),
            urls("Bison Futé / DIR (Licence Ouverte 2.0)"),
        )
        assertEquals(listOf("ODbL 1.0" to "https://opendatacommons.org/licenses/odbl/1-0/"), urls("ODbL 1.0"))
        assertEquals(
            listOf(plain("That selection is under the "), lic("ODbL", "https://opendatacommons.org/licenses/odbl/1-0/"), plain(".")),
            licenseParts("That selection is under the ODbL."),
        )
        assertEquals(listOf(plain("Apache-2.01")), licenseParts("Apache-2.01"))
    }

    @Test
    fun `leaves a word after the version out of the licence`() {
        assertEquals(
            listOf(lic("CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0/"), plain(" or GFDL")),
            licenseParts("CC BY-SA 3.0 or GFDL"),
        )
        assertEquals(listOf(lic("CC BY 4.0", by4), plain(" de")), licenseParts("CC BY 4.0 de"))
    }

    @Test
    fun `doesn't link what it doesn't know`() {
        assertEquals(listOf(plain("Public domain")), licenseParts("Public domain"))
        assertEquals(listOf(plain("CC BY-NC 4.0")), licenseParts("CC BY-NC 4.0"))
        assertEquals(listOf(plain("CC BY 5.0")), licenseParts("CC BY 5.0"))
        assertEquals(listOf(plain("")), licenseParts(""))
    }
}
