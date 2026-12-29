package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FooterWarningTest {
    private fun pick(
        timeRestricted: Boolean = false,
        steps: Boolean = false,
        plannedImpossible: Boolean = false,
        closure: Boolean = false,
        evLoad: Load? = null,
        evStops: Int? = null,
        reports: Int = 0,
        zone: Boolean = false,
        passesClosure: Boolean = false,
        trafficIncomplete: Boolean = false,
        crossesBorder: Boolean = false,
        wheelchair: Boolean = false,
        motorway: Boolean = false,
        localDrive: Boolean = false,
        mountainPath: Boolean = false,
    ) = pickFooterWarning(
        timeRestricted, passesClosure, trafficIncomplete, steps, plannedImpossible, closure,
        evLoad, evStops, reports, zone, crossesBorder, wheelchair, motorway, localDrive, mountainPath,
    )

    @Test
    fun `nothing to say`() {
        assertNull(pick())
    }

    @Test
    fun `what keeps the route from being taken comes first`() {
        val all = pick(true, true, true, true, Load.DONE, null, 3, true)
        assertEquals(FooterKind.TIME_RESTRICTED, all)
        // the route through a closure, before the reports that name that closure
        assertEquals(FooterKind.PASSES_CLOSURE, pick(passesClosure = true, steps = true, closure = true, reports = 1))
        assertEquals(FooterKind.STEPS, pick(steps = true, plannedImpossible = true, closure = true))
        assertEquals(FooterKind.PLANNED_IMPOSSIBLE, pick(plannedImpossible = true, closure = true, reports = 2))
        assertEquals(FooterKind.CLOSURE, pick(closure = true, evLoad = Load.DONE, reports = 2))
    }

    @Test
    fun `missing traffic gives way to known closures and charging needs`() {
        assertEquals(FooterKind.CLOSURE, pick(trafficIncomplete = true, closure = true))
        assertEquals(FooterKind.EV_SUGGESTED, pick(trafficIncomplete = true, evLoad = Load.DONE, evStops = 1))
        assertEquals(FooterKind.TRAFFIC_INCOMPLETE, pick(trafficIncomplete = true, crossesBorder = true, reports = 1))
    }

    @Test
    fun `a closure among the reports is said as one, not counted`() {
        assertEquals(FooterKind.CLOSURE, pick(closure = true, reports = 1))
        assertEquals(FooterKind.REPORTS, pick(reports = 1))
    }

    @Test
    fun `an electric car's range before traffic reports`() {
        assertEquals(FooterKind.EV_NO_CHARGER, pick(evLoad = Load.DONE, evStops = null, reports = 4))
        assertEquals(FooterKind.EV_SUGGESTED, pick(evLoad = Load.DONE, evStops = 2, reports = 4))
    }

    @Test
    fun `stops of the user's that cover the range leave nothing to suggest`() {
        assertNull(pick(evLoad = Load.DONE, evStops = 0))
        assertEquals(FooterKind.ZONE, pick(evLoad = Load.DONE, evStops = 0, zone = true))
    }

    @Test
    fun `a lookup on its way or failed claims nothing, and gives way to the reports`() {
        assertEquals(FooterKind.EV_CHECKING, pick(evLoad = Load.LOADING))
        assertEquals(FooterKind.EV_UNAVAILABLE, pick(evLoad = Load.ERROR, zone = true))
        assertEquals(FooterKind.REPORTS, pick(evLoad = Load.LOADING, reports = 1))
    }

    @Test
    fun `a border is visible beside Start but gives way to closures`() {
        assertEquals(FooterKind.BORDER, pick(crossesBorder = true))
        assertEquals(FooterKind.BORDER, pick(reports = 1, crossesBorder = true))
        assertEquals(FooterKind.CLOSURE, pick(closure = true, crossesBorder = true))
        assertEquals(FooterKind.MOUNTAIN_PATH, pick(mountainPath = true, crossesBorder = true))
    }

    @Test
    fun `a motorway despite the preference comes before routine reports but after closures`() {
        assertEquals(FooterKind.MOTORWAY, pick(motorway = true, reports = 1))
        assertEquals(FooterKind.CLOSURE, pick(motorway = true, closure = true))
    }

    @Test
    fun `a wheelchair walk always says what isn't checked, unless something worse is known`() {
        assertEquals(FooterKind.WHEELCHAIR_UNCHECKED, pick(wheelchair = true))
        assertEquals(FooterKind.WHEELCHAIR_UNCHECKED, pick(wheelchair = true, crossesBorder = true, reports = 2, zone = true))
        assertEquals(FooterKind.STEPS, pick(wheelchair = true, steps = true))
        assertEquals(FooterKind.CLOSURE, pick(wheelchair = true, closure = true))
    }

    @Test
    fun `a local drive warns before routine reports but yields to a closure or charging stop`() {
        assertEquals(FooterKind.ON_PHONE, pick(localDrive = true, reports = 1, zone = true))
        assertEquals(FooterKind.ON_PHONE, pick(localDrive = true, crossesBorder = true))
        assertEquals(FooterKind.PASSES_CLOSURE, pick(localDrive = true, passesClosure = true))
        assertEquals(FooterKind.CLOSURE, pick(localDrive = true, closure = true))
        assertEquals(FooterKind.EV_SUGGESTED, pick(localDrive = true, evLoad = Load.DONE, evStops = 1))
    }

    @Test
    fun `the low-emission zone only when nothing else is to say`() {
        assertEquals(FooterKind.ZONE, pick(zone = true))
        assertEquals(FooterKind.REPORTS, pick(reports = 2, zone = true))
    }
}
