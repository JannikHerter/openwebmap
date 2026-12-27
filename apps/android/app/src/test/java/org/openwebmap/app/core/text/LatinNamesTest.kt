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
            Triple("bg", "бул. Княгиня Мария Луиза", "bul. Knyaginya Mariya Luiza"),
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
    }

    @Test
    fun `adds it once to each name of an instruction`() {
        assertEquals(
            "Weiter auf Α8, Αθήνα - Πάτρα (Athina - Patra), Αθήνα (Athina).",
            namesInBothScripts("Weiter auf Α8, Αθήνα - Πάτρα, Αθήνα.", listOf("Αθήνα", "Πάτρα", "Αθήνα - Πάτρα", "Α8"), "gr"),
        )
        assertEquals("Auf Нишка abbiegen.", namesInBothScripts("Auf Нишка abbiegen.", listOf("Ниш"), "rs"))
        assertEquals("Auf бул. (Нов) / bul. (Nov) abbiegen.", namesInBothScripts("Auf бул. (Нов) abbiegen.", listOf("бул. (Нов)"), "bg"))
    }
}
