package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Test

/** The cases of apps/web/src/lib/latin.test.ts; the letters themselves are checked in TextTest. */
class LatinNamesTest {
    @Test
    fun `writes names as the signs of the country`() {
        for ((country, name, want) in listOf(
            Triple("gr", "Ερμού", "Ermou"),
            Triple("gr", "Λεωφόρος Βασιλίσσης Σοφίας 52", "Leoforos Vasilissis Sofias 52"),
            Triple("gr", "Αγίου Παύλου", "Agiou Pavlou"),
            Triple("gr", "ΑΓΓΕΛΟΥ", "ANGELOU"),
            Triple("gr", "ΕΟ56", "EO56"),
            Triple("cy", "Μπότσαρη", "Botsari"),
            Triple("gr", "Πλατεία Καραϊσκάκη", "Plateia Karaiskaki"),
            Triple("bg", "бул. Княгиня Мария Луиза", "bul. Knyaginya Maria Luiza"),
            Triple("bg", "СОФИЯ - Илиянци", "SOFIA - Iliyantsi"),
            Triple("bg", "Щипка", "Shtipka"),
            Triple("rs", "Његошева", "Njegoševa"),
            Triple("rs", "Кнеза Милоша", "Kneza Miloša"),
            Triple("me", "Ђорђа Вашингтона", "Đorđa Vašingtona"),
            Triple("mk", "Ѓорче Петров", "Gjorche Petrov"),
            Triple("ge", "შოთა რუსთაველის გამზირი", "Shota Rustavelis Gamziri"),
            Triple("ge", "მე-17 ქუჩა", "Me-17 Kucha"),
            Triple("ge", "1-ლი ქუჩა", "1-li Kucha"),
            Triple("ge", "ვაჟა-ფშაველას გამზირი", "Vazha-Pshavelas Gamziri"),
            Triple("ge", "ს 1", "S 1"),
            Triple("am", "Չարենցի փողոց", "Charentsi poghots"),
            Triple("am", "Երևան-Գյումրի մայրուղի", "Yerevan-Gyumri mayrughi"),
            Triple("am", "Ոսկեվազ", "Voskevaz"),
            Triple("am", "Թումանյան փողոց 3Ե", "Tumanyan poghots 3E"),
            Triple(null, "Хаџи-Рувимова", "Hadži-Ruvimova"),
        )) assertEquals(want, latinText(name, country))
        for (s in listOf("Łódź", "Straße des 17. Juni", "شارع", "東京")) assertEquals(s, latinText(s))
    }

    @Test
    fun `adds the Latin spelling to a name`() {
        assertEquals("Ερμού (Ermou)", bothScripts("Ερμού", "gr"))
        assertEquals("Ниш (југ) / Niš (jug)", bothScripts("Ниш (југ)", "rs"))
        for (n in listOf("ΕΟ56", "ს 1", "А2", "მცხეთა MTSKHETA", "Софија / Sofija", "Hauptstraße")) assertEquals(n, bothScripts(n, "gr"))
        // only partly in Latin letters
        assertEquals("Скопје Airport (Skopje Airport)", bothScripts("Скопје Airport", "mk"))
        assertEquals("Блок 45/Blok 70 (Blok 45/Blok 70)", bothScripts("Блок 45/Blok 70", "rs"))
        assertEquals("Блок 45/Blok 45", bothScripts("Блок 45/Blok 45", "rs"))
    }

    @Test
    fun `adds it once to each name of an instruction`() {
        assertEquals(
            "Weiter auf Α8, Αθήνα - Πάτρα (Athina - Patra), Αθήνα (Athina).",
            namesInBothScripts("Weiter auf Α8, Αθήνα - Πάτρα, Αθήνα.", listOf("Αθήνα", "Πάτρα", "Αθήνα - Πάτρα", "Α8"), "gr"),
        )
        assertEquals("Auf Нишка (Niška) abbiegen.", namesInBothScripts("Auf Нишка abbiegen.", listOf("Ниш"), "rs"))
        assertEquals("Auf бул. (Нов) / bul. (Nov) abbiegen.", namesInBothScripts("Auf бул. (Нов) abbiegen.", listOf("бул. (Нов)"), "bg"))
    }

    @Test
    fun `a sign in both scripts is shown as it is and said once`() {
        val sign = listOf("Ниш", "Niš")
        assertEquals(listOf("Ниш (Niš)", "Beograd"), listInBothScripts(sign + "Beograd", "rs"))
        assertEquals(listOf("София (Sofia)"), listInBothScripts(listOf("Sofia", "София"), "bg"))
        // the first stays the first
        assertEquals(listOf("Ниш (Niš)", "Beograd"), listInBothScripts(listOf("Niš", "Beograd", "Ниш"), "rs"))
        assertEquals("София / Sofia", bothScripts("София / Sofia", "bg"))
        assertEquals("Richtung Ниш/Niš.", namesInBothScripts("Richtung Ниш/Niš.", sign, "rs"))
        // the Latin one is on the next turn's sign, not in this instruction
        assertEquals("Auf Ниш (Niš) abbiegen.", namesInBothScripts("Auf Ниш abbiegen.", sign, "rs"))
        // a name that is part of a longer one is no name of its own
        val blocks = listOf("Блок 4", "Blok 45", "Blok 4")
        assertEquals("Richtung Блок 4 (Blok 4)/Blok 45.", namesInBothScripts("Richtung Блок 4/Blok 45.", blocks, "rs"))
        assertEquals("Richtung Blok 4/Blok 45.", spokenNames("Richtung Блок 4/Blok 45.", blocks, "rs"))
        assertEquals("Richtung Niš, Niš jug.", spokenNames("Richtung Ниш, Niš jug.", listOf("Ниш", "Niš jug", "Niš"), "rs"))
        val then = "Rechts Richtung Ниш, Niš jug. Dann Richtung Niš/Ниш."
        assertEquals("Rechts Richtung Niš, Niš jug. Dann Richtung Niš.", spokenNames(then, listOf("Ниш", "Niš jug", "Niš"), "rs"))
        val both = "Richtung Нови Сад / Novi Sad."
        assertEquals(both, namesInBothScripts(both, listOf("Нови Сад / Novi Sad", "Нови Сад"), "rs"))
        fun say(text: String, names: List<String>, country: String) = spokenNames("Richtung $text.", names, country)
        assertEquals("Richtung Niš.", say("Ниш, Niš", sign, "rs"))
        assertEquals("Richtung Niš.", say("Niš/Ниш", sign, "rs"))
        assertEquals("Richtung Sofija.", say("Софија / Sofija", listOf("Софија / Sofija"), "rs"))
        assertEquals("Richtung MTSKHETA.", say("მცხეთა MTSKHETA", listOf("მცხეთა MTSKHETA"), "ge"))
        assertEquals("Richtung Blok 45.", say("Блок 45/Blok 45", listOf("Блок 45/Blok 45"), "rs"))
        // two different names, one in each script
        assertEquals("Richtung Blok 45/Blok 70.", say("Блок 45/Blok 70", listOf("Блок 45/Blok 70"), "rs"))
        assertEquals("Richtung Blok 45/Blok 70.", say("Блок 45/Blok 70", listOf("Блок 45", "Blok 70"), "rs"))
        assertEquals("Richtung Niš, Beograd.", say("Ниш, Beograd", listOf("Ниш", "Beograd"), "rs"))
        assertEquals("Richtung Skopje Airport.", say("Скопје Airport", listOf("Скопје Airport"), "mk"))
    }

    @Test
    fun `knows names that the router doesn't list by their letters`() {
        fun show(text: String) = namesInBothScripts(text, listOf("А1"), "bg")
        fun say(text: String) = spokenNames(text, listOf("А1"), "bg")
        assertEquals("Turn right onto А1 toward София (Sofia).", show("Turn right onto А1 toward София."))
        assertEquals("Turn right toward София, Sofia.", show("Turn right toward София, Sofia."))
        assertEquals("Turn right toward Sofia.", say("Turn right toward София, Sofia."))
        assertEquals("Turn right onto A1 toward Sofia/Pernik.", say("Turn right onto А1 toward София/Перник."))
        assertEquals("Turn toward SOFIA.", say("Turn toward София/SOFIA."))
        assertEquals("Turn toward София/SOFIA.", show("Turn toward София/SOFIA."))
        assertEquals("Turn toward Е79-София (Sofia).", show("Turn toward Е79-София."))
        assertEquals("Turn toward E79-Sofia.", say("Turn toward Е79-София/Sofia."))
        assertEquals("Turn toward 1-Άργος/Argos.", show("Turn toward 1-Άργος/Argos."))
        assertEquals("Turn toward 1-Argos.", say("Turn toward 1-Άργος/Argos."))
        // (a one-line row's address)
        assertEquals("Niš, Serbia", spokenNames("Ниш / Niš, Serbia", emptyList(), "rs"))
        assertEquals("Bear left to ΕΟ1-Άργος (Argos), ს1-თბილისი (Tbilisi).", show("Bear left to ΕΟ1-Άργος, ს1-თბილისი."))
        // an address: its numbers stay out, but not a number's own ending
        assertEquals(
            "бул. Витоша (bul. Vitosha) 5, 1000 София (Sofia), 1ва Поликлиника (1va Poliklinika)",
            show("бул. Витоша 5, 1000 София, 1ва Поликлиника"),
        )
        // two destinations, one of them the end or the start of the other
        assertEquals("Turn toward Novi Beograd/Beograd.", say("Turn toward Novi Beograd/Београд."))
        assertEquals("Turn toward Beograd, Beograd jug.", say("Turn toward Београд, Beograd jug."))
        assertEquals(
            "Turn left onto бул. Княгиня Мария-Луиза (bul. Knyaginya Maria-Luiza). Then ЕО56.",
            show("Turn left onto бул. Княгиня Мария-Луиза. Then ЕО56."),
        )
    }
}
