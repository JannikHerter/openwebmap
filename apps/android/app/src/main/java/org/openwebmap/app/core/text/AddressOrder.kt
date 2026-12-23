package org.openwebmap.app.core.text

import java.util.Locale

/*
 * The order an address is written in, by country: "12 rue de la Paix, 75002 Paris", "Calle Mayor
 * 1, 28013 Madrid", "10 Downing Street, London SW1A 2AA". n is the house number, s the street,
 * z the postcode, c the city. Only the countries that differ from USUAL (a port of
 * packages/shared/src/addresses.ts; AddressOrderTest compares it with the geocoder's
 * countries.json).
 */
private const val USUAL = "s n, z c"
private val ORDERS: Map<String, String> = mapOf(
    "n s, z c" to "ad fr lu mc",
    "n s, c z" to "gb gg gi im je mt",
    "n s, c, z" to "ie",
    "s n, c, z" to "lv ru ua",
).flatMap { (order, codes) -> codes.split(' ').map { it to order } }.toMap()

/** The country's order ("de" → "s n, z c"), by ISO code in either case. */
fun addressOrder(country: String?): String = country?.let { ORDERS[it.lowercase(Locale.ROOT)] } ?: USUAL

private fun joined(a: String?, b: String?, separator: String = " "): String = when {
    a.isNullOrEmpty() -> b.orEmpty()
    b.isNullOrEmpty() -> a
    else -> "$a$separator$b"
}

/** "Calle Mayor 1", "10 Downing Street"; either part alone as it is. */
fun streetLine(country: String?, street: String?, housenumber: String?): String =
    if (addressOrder(country).startsWith("n")) joined(housenumber, street) else joined(street, housenumber)

/** "75002 Paris", "London SW1A 2AA", "Dublin, D02 X285"; either part alone as it is. */
fun townLine(country: String?, postcode: String?, city: String?): String {
    val order = addressOrder(country)
    return if (order.endsWith("z c")) joined(postcode, city) else joined(city, postcode, if (order.endsWith("c, z")) ", " else " ")
}
