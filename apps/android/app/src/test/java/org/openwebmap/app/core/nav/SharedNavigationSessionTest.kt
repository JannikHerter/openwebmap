package org.openwebmap.app.core.nav

import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route

/** Every `@Test` there, with the rules shared with the web app. */
class SharedNavigationSessionTest : NavigationSessionTest() {
    override val rules: (Route, List<Place>) -> DriveRules = ::CoreDrive
}
