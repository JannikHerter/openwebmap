package org.openwebmap.app.core.geo

/**
 * Where people drive on the left (ISO codes in lower case), and so go round a roundabout
 * clockwise. The whole world, not only the countries we serve: a new one must not be forgotten
 * here. Checked against OSM's country-coder. Web: lib/roadRules.ts.
 */
private val LEFT = (
    "ac ag ai au bb bd bm bn bs bt bw cc ck cx cy dm fj fk gb gd gg gs gy hk hm id ie im in jm " +
        "je jp ke ki kn ky lc lk ls mo ms mt mu mv mw my mz na nf np nr nu nz pg pk pn sb sc sg sh " +
        "sr sz ta tc th tk tl to tt tv tz ug vc vg vi ws za zm zw"
    ).split(" ").toSet()

fun drivesOnLeft(country: String?): Boolean = country in LEFT
