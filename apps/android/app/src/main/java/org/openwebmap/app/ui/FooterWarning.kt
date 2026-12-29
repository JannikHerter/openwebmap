package org.openwebmap.app.ui

/** Which warning appears beside Start in the directions footer (most pressing first). */
internal enum class FooterKind {
    /** Part of the route is closed to cars at this time (the route is the one outside it). */
    TIME_RESTRICTED,

    /** No way round a closure: the route passes it. */
    PASSES_CLOSURE,

    /** Steps or an escalator on a step-free walk. */
    STEPS,

    /** A bike route includes a path graded for mountain or alpine hiking. */
    MOUNTAIN_PATH,

    /** Planned closures the router couldn't go around. */
    PLANNED_IMPOSSIBLE,

    /** A closure among the reports near the route. */
    CLOSURE,

    /** A wheelchair walk: its kerbs, width and slope aren't checked (docs/accessibility.md). */
    WHEELCHAIR_UNCHECKED,

    /** An electric car's range: no fast charger near part of the route. */
    EV_NO_CHARGER,

    /** An electric car's range: charging stops are suggested (not yet part of the trip). */
    EV_SUGGESTED,

    /** This drive was calculated before all live closures were available. */
    TRAFFIC_INCOMPLETE,

    /** The phone routed a drive without live traffic while the app was online. */
    ON_PHONE,

    /** A national border on the way. */
    BORDER,

    /** A motorway despite the preference to avoid them. */
    MOTORWAY,

    /** Traffic reports near the route (planned works for a trip planned ahead). */
    REPORTS,

    /** An electric car's range: the chargers are being looked up. */
    EV_CHECKING,

    /** An electric car's range: the chargers couldn't be looked up. */
    EV_UNAVAILABLE,

    /** A low-emission zone on the way (only without the others: most city trips cross one). */
    ZONE,
}

/**
 * The footer line's choice. `evStops`: for a route the range doesn't cover, the suggested stops
 * (null: no charger found), with `evLoad` the lookup's state; `evLoad` null when the range
 * covers the route (or it isn't an electric car's).
 */
internal fun pickFooterWarning(
    timeRestricted: Boolean,
    passesClosure: Boolean,
    trafficIncomplete: Boolean,
    stepsOnStepFree: Boolean,
    plannedImpossible: Boolean,
    closure: Boolean,
    evLoad: Load?,
    evStops: Int?,
    reports: Int,
    zone: Boolean,
    crossesBorder: Boolean,
    wheelchairWalk: Boolean,
    motorway: Boolean,
    localDrive: Boolean,
    mountainPath: Boolean,
): FooterKind? = when {
    timeRestricted -> FooterKind.TIME_RESTRICTED
    passesClosure -> FooterKind.PASSES_CLOSURE
    stepsOnStepFree -> FooterKind.STEPS
    mountainPath -> FooterKind.MOUNTAIN_PATH
    plannedImpossible -> FooterKind.PLANNED_IMPOSSIBLE
    closure -> FooterKind.CLOSURE
    wheelchairWalk -> FooterKind.WHEELCHAIR_UNCHECKED
    evLoad == Load.DONE && evStops == null -> FooterKind.EV_NO_CHARGER
    evLoad == Load.DONE && evStops != null && evStops > 0 -> FooterKind.EV_SUGGESTED
    trafficIncomplete -> FooterKind.TRAFFIC_INCOMPLETE
    localDrive -> FooterKind.ON_PHONE
    crossesBorder -> FooterKind.BORDER
    motorway -> FooterKind.MOTORWAY
    reports > 0 -> FooterKind.REPORTS
    evLoad == Load.LOADING -> FooterKind.EV_CHECKING
    evLoad == Load.ERROR -> FooterKind.EV_UNAVAILABLE
    zone -> FooterKind.ZONE
    else -> null
}
