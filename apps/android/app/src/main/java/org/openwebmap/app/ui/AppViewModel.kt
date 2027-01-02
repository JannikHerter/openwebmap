package org.openwebmap.app.ui

import org.openwebmap.app.core.model.trafficCountries
import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.channels.produce
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.shareIn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.awaitDrawn
import org.openwebmap.app.nav.TripService
import org.openwebmap.app.core.api.Said
import org.openwebmap.app.core.api.canFollow
import org.openwebmap.app.core.api.costingOptions
import org.openwebmap.app.core.api.leavingFrom
import org.openwebmap.app.core.api.quickestS
import org.openwebmap.app.core.api.SharedTrips
import org.openwebmap.app.core.api.SharingLoad
import org.openwebmap.app.core.api.asksForSharing
import org.openwebmap.app.core.api.cursor
import org.openwebmap.app.core.api.keeping
import org.openwebmap.app.core.api.planInSteps
import org.openwebmap.app.core.api.forList
import org.openwebmap.app.core.api.usesSharing
import org.openwebmap.app.core.api.withPage
import org.openwebmap.app.core.api.SLOW_SEARCH_TIMEOUT_MS
import org.openwebmap.app.core.api.isSlowSearch
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.RegionSuggestions
import org.openwebmap.app.core.api.ImageryNote
import org.openwebmap.app.core.api.imageryNotes
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.api.AlongQuery
import org.openwebmap.app.core.api.alongQuery
import org.openwebmap.app.core.api.findDetours
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.reachChoice
import org.openwebmap.app.core.api.tooManyRequests
import org.openwebmap.app.core.api.BikeTab
import org.openwebmap.app.core.api.ModeTime
import org.openwebmap.app.core.api.modeTime
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.api.nearbyPlaces
import org.openwebmap.app.core.api.facilities
import org.openwebmap.app.core.api.facilityTag
import org.openwebmap.app.core.api.withFacilities
import org.openwebmap.app.core.api.SuggestionKey
import org.openwebmap.app.core.api.PhoneSuggestions
import org.openwebmap.app.core.api.Departure
import org.openwebmap.app.core.api.DepartureEstimate
import org.openwebmap.app.core.api.BoardAnswer
import org.openwebmap.app.core.api.BoardQuery
import org.openwebmap.app.core.api.TripStops
import org.openwebmap.app.core.api.Forecast
import org.openwebmap.app.core.api.Found
import org.openwebmap.app.core.api.Inside
import org.openwebmap.app.core.api.InsideKind
import org.openwebmap.app.core.api.PlaceDescription
import org.openwebmap.app.core.api.PlaceMedia
import org.openwebmap.app.core.api.RowMedia
import org.openwebmap.app.core.api.isVenue
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.api.REACH_DEFAULT_MINUTES
import org.openwebmap.app.core.api.Rings
import org.openwebmap.app.core.api.SourcesResponse
import org.openwebmap.app.core.api.StreetPicture
import org.openwebmap.app.core.api.StreetArea
import org.openwebmap.app.core.api.StreetPictureRef
import org.openwebmap.app.core.api.StreetResult
import org.openwebmap.app.core.api.TransitArea
import org.openwebmap.app.core.api.TransitException
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.PageStatus
import org.openwebmap.app.core.api.TransitPage
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.preferredTrip
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.api.TransitSearch
import org.openwebmap.app.core.api.refreshMs
import org.openwebmap.app.core.api.runsToAsk
import org.openwebmap.app.core.api.toReach
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.api.alternativeBaselineS
import org.openwebmap.app.core.api.fastestRouteIndex
import org.openwebmap.app.core.api.insertIndex
import org.openwebmap.app.core.api.searchAlongRoute
import org.openwebmap.app.core.api.namedStopsAhead
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.OutsideRegion
import org.openwebmap.app.core.geo.outsideRegion
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.PIVOT_POSITION_MAX_AGE_MS
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.searchPivot
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.resolveTapped
import org.openwebmap.app.core.place.OVERTURE_SOURCE
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.model.savedTapped
import org.openwebmap.app.core.model.withResolved
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.ListedKind
import org.openwebmap.app.core.model.kindWords
import org.openwebmap.app.core.model.mediaQuery
import org.openwebmap.app.core.model.AREA_MIN_ZOOM
import org.openwebmap.app.core.model.movedAway
import org.openwebmap.app.core.model.Cuisine
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.Filter
import org.openwebmap.app.core.model.Note
import org.openwebmap.app.core.model.QueryIntent
import org.openwebmap.app.core.model.parseQuery
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.FollowedTrack
import org.openwebmap.app.core.model.MAX_RECENT
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.api.ChargersUnavailableException
import org.openwebmap.app.core.api.ChargeLocation
import org.openwebmap.app.core.api.ComplaintResult
import org.openwebmap.app.core.api.FUEL_MAX_SOURCES
import org.openwebmap.app.core.api.FuelMaxPrices
import org.openwebmap.app.core.api.FuelSource
import org.openwebmap.app.core.api.FuelStation
import org.openwebmap.app.core.api.ParkSpot
import org.openwebmap.app.core.api.MTSK_SOURCE
import org.openwebmap.app.core.api.assignStations
import org.openwebmap.app.core.api.isFeedStation
import org.openwebmap.app.core.api.isFuelStation
import org.openwebmap.app.core.api.listFuelKind
import org.openwebmap.app.core.api.maxPricesAt
import org.openwebmap.app.core.api.placeFromStation
import org.openwebmap.app.core.api.ParkingSite
import org.openwebmap.app.core.api.ParkingTypical
import org.openwebmap.app.core.api.VenueOccupancy
import org.openwebmap.app.core.api.assignSites
import org.openwebmap.app.core.api.availability
import org.openwebmap.app.core.api.boxAround
import org.openwebmap.app.core.api.feedBoxes
import org.openwebmap.app.core.api.freeLabel
import org.openwebmap.app.core.api.freshStatus
import org.openwebmap.app.core.api.locationFor
import org.openwebmap.app.core.api.namesOperator
import org.openwebmap.app.core.api.placeFromLocation
import org.openwebmap.app.core.api.matchesParkingSite
import org.openwebmap.app.core.api.tidyName
import org.openwebmap.app.core.model.ChargerFilter
import org.openwebmap.app.core.nav.DriveSummary
import org.openwebmap.app.core.nav.compareDrive
import org.openwebmap.app.core.nav.PARKED_ID
import org.openwebmap.app.core.nav.ParkedCar
import org.openwebmap.app.core.nav.walkBackMin
import org.openwebmap.app.core.live.LiveLink
import org.openwebmap.app.core.live.LivePosition
import org.openwebmap.app.core.live.LiveViewResult
import org.openwebmap.app.core.live.NoLocationException
import org.openwebmap.app.core.live.liveUpdates
import org.openwebmap.app.core.model.matchesCharger
import org.openwebmap.app.core.model.NearbyFilter
import org.openwebmap.app.core.model.NearbyHours
import org.openwebmap.app.core.model.isOpenAt
import org.openwebmap.app.core.model.byRelevance
import org.openwebmap.app.core.model.matchesFilters
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.AirQuality
import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.api.RadarFrame
import org.openwebmap.app.core.api.RadarFrames
import org.openwebmap.app.core.api.WarningsResponse
import org.openwebmap.app.core.api.samplesAlong
import org.openwebmap.app.core.api.ChargingPlace
import org.openwebmap.app.core.api.ChargingStop
import org.openwebmap.app.core.api.alongOf
import org.openwebmap.app.core.api.battery
import org.openwebmap.app.core.api.chargePlan
import org.openwebmap.app.core.api.chargingPlaces
import org.openwebmap.app.core.api.withChargingMinutes
import org.openwebmap.app.core.api.planChargingStops
import org.openwebmap.app.core.api.coveredBy
import org.openwebmap.app.core.api.stopShapeIndices
import org.openwebmap.app.core.api.TripUse
import org.openwebmap.app.core.api.warmthAlong
import org.openwebmap.app.core.api.staysS
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.anyVehicle
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.withLabel
import org.openwebmap.app.core.model.findSaved
import org.openwebmap.app.core.model.withSaved
import org.openwebmap.app.core.model.withoutSaved
import org.openwebmap.app.core.nav.Simulation
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.StopPreview
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.data.RequestServer
import org.openwebmap.app.core.offline.OfflineBox
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.regionNear
import org.openwebmap.app.core.offline.regionsFor
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.MAX_VIA_STOPS
import org.openwebmap.app.core.text.NavigationMode
import org.openwebmap.app.core.api.NoteResult
import org.openwebmap.app.core.api.menuNoteText
import org.openwebmap.app.core.api.LezZone
import org.openwebmap.app.core.trip.JunctionsResolved
import org.openwebmap.app.core.trip.MAX_JUNCTIONS
import org.openwebmap.app.core.trip.MEETING_TAGS
import org.openwebmap.app.core.trip.MeetingPlace
import org.openwebmap.app.core.trip.meetingCandidates
import org.openwebmap.app.core.trip.meetingCentre
import org.openwebmap.app.core.trip.meetingPlaces
import org.openwebmap.app.core.trip.meetingRadiusKm
import org.openwebmap.app.core.trip.parseJunctionNumbers
import org.openwebmap.app.core.trip.roundTripPoints
import org.openwebmap.app.core.importer.GpxTrack
import org.openwebmap.app.core.geo.zoneAt
import kotlinx.coroutines.async
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.text.directionsLink
import org.openwebmap.app.core.text.outingFrom
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.outing.OutingDeps
import org.openwebmap.app.core.outing.OutingException
import org.openwebmap.app.core.outing.OutingInput
import org.openwebmap.app.core.outing.OutingPlan
import org.openwebmap.app.core.outing.OutingSettings
import org.openwebmap.app.core.outing.PARKING_RADIUS_KM
import org.openwebmap.app.core.outing.planOuting
import org.openwebmap.app.core.outing.DesignDeps
import org.openwebmap.app.core.outing.DesignInput
import org.openwebmap.app.core.outing.DesignResult
import org.openwebmap.app.core.outing.TourSuggestion
import org.openwebmap.app.core.outing.designTour
import org.openwebmap.app.core.outing.HikesException
import org.openwebmap.app.core.outing.HikesRoute
import org.openwebmap.app.core.outing.STAGE_LENGTHS
import org.openwebmap.app.core.outing.Stage
import org.openwebmap.app.core.outing.TRAVEL_TIMES
import org.openwebmap.app.core.outing.hikesRequest
import org.openwebmap.app.core.outing.hikingDay
import org.openwebmap.app.core.outing.stageLine
import org.openwebmap.app.core.outing.stageTrip
import org.openwebmap.app.core.text.routeOptionsFrom
import org.openwebmap.app.core.text.toGPXRoute
import org.openwebmap.app.map.Sketch
import org.openwebmap.app.core.api.RoadBreakdown
import org.openwebmap.app.core.api.zonesOnRoute
import org.openwebmap.app.core.api.OwnReview
import org.openwebmap.app.core.api.ReviewChange
import org.openwebmap.app.core.api.ReviewDraft
import org.openwebmap.app.core.api.ReviewKey
import org.openwebmap.app.core.api.ReviewOriginal
import org.openwebmap.app.core.api.parseReviewKeys
import org.openwebmap.app.core.api.signDeletion
import org.openwebmap.app.core.api.signEdit
import org.openwebmap.app.data.OwnKeys
import org.openwebmap.app.core.api.ReviewSummary
import org.openwebmap.app.core.api.ReviewsResponse
import org.openwebmap.app.core.api.noteText
import org.openwebmap.app.core.api.osmRef
import org.openwebmap.app.core.api.reviewName
import org.openwebmap.app.core.api.reviewable
import org.openwebmap.app.core.api.signReview
import org.openwebmap.app.core.importer.ImportChoice
import org.openwebmap.app.core.importer.ImportItem
import org.openwebmap.app.core.importer.ImportReview
import org.openwebmap.app.core.importer.Imported
import org.openwebmap.app.core.importer.PickedFile
import org.openwebmap.app.core.importer.indexed
import org.openwebmap.app.core.importer.isBareImport
import org.openwebmap.app.core.importer.locate
import org.openwebmap.app.core.importer.readFiles
import org.openwebmap.app.core.text.MergedPlaces
import org.openwebmap.app.core.text.mergePlaces
import org.openwebmap.app.core.text.namesInBothScripts
import org.openwebmap.app.core.text.readTransfer
import org.openwebmap.app.core.text.SavedCopy
import org.openwebmap.app.core.text.SharedList
import org.openwebmap.app.core.text.placeKey
import org.openwebmap.app.core.text.readSharedList
import org.openwebmap.app.core.text.withSavedCopy
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.model.hiddenAfterRename
import org.openwebmap.app.core.model.listNamed
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.model.tidyHidden
import org.openwebmap.app.core.model.withNote
import org.openwebmap.app.core.model.withOnList
import org.openwebmap.app.core.model.withOwnLabel
import org.openwebmap.app.core.model.withRenamedList
import org.openwebmap.app.core.model.withUndone
import org.openwebmap.app.core.model.withoutList
import org.openwebmap.app.core.model.withoutPlace
import org.openwebmap.app.core.text.newPlaces
import org.openwebmap.app.core.text.parseCoordinates
import org.openwebmap.app.core.text.findPlusCode
import org.openwebmap.app.core.text.plusCodeSpot
import org.openwebmap.app.core.api.firstSettlement
import org.openwebmap.app.core.api.isTownOf
import org.openwebmap.app.core.api.OpenPrice
import org.openwebmap.app.core.api.PaidEnergy
import org.openwebmap.app.core.api.TripPrices
import org.openwebmap.app.core.api.boxAtStart
import org.openwebmap.app.core.api.openPrice
import org.openwebmap.app.data.Accent
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.scheduled
import org.openwebmap.app.location.ageMs
import org.openwebmap.app.location.GUIDANCE_MAX_ACCURACY_M
import org.openwebmap.app.location.ROUTE_START_MAX_AGE_MS
import org.openwebmap.app.location.anyFix
import org.openwebmap.app.location.awaitFreshFix
import org.openwebmap.app.location.awaitRecentFix
import org.openwebmap.app.location.recentFix
import org.openwebmap.app.location.SteadyPosition
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.map.TRAFFIC_REFRESH_MS
import org.openwebmap.app.map.TrafficFeed
import org.openwebmap.app.nav.PhonePlan
import org.openwebmap.app.data.normalizeServerUrl
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.pow
import androidx.annotation.StringRes

/** What the panel (bottom sheet on phones, side panel on wide screens) shows. */
enum class Panel { HOME, SEARCH, PLACE, CATEGORY, DIRECTIONS, STEPS, RENTALS, TRANSIT_TRIP, FOLLOWING, EVENT, SAVED, SAVED_LIST, SETTINGS, OFFLINE, OFFLINE_AREA, REACH, MEASURE, TRAFFIC, LICENCES, TIMELINE, DRIVES, DRIVE, SHARED_LIST, HIKES, ADD_PLACE }

/**
 * "Add a missing place" (web: ui/AddPlacePanel.tsx `AddPlace`): its pin (taps on the map move it
 * until the note is sent), what is filled in and how sending went. Kept here, not in the
 * panel: turning the phone moves the panel between the sheet and the side, which would forget
 * it, and the note is sent even when the panel goes away meanwhile.
 */
data class AddPlaceUi(
    val at: LngLat,
    /** The name searched for at first, then what is typed. */
    val name: String = "",
    /**
     * Whether the user put the pin there. From a search it starts where the map looks, which
     * isn't where the place is: the note waits until a tap placed it.
     */
    val placed: Boolean = true,
    val kindId: String? = null,
    val hours: String = "",
    val website: String = "",
    val phone: String = "",
    val note: String = "",
    val sending: Boolean = false,
    /** Sent: the pin stays where the note is. */
    val result: NoteResult? = null,
    val saved: Boolean = false,
    /** Which form this is: a note sent for one that was closed meanwhile isn't another's. */
    val form: Int = 0,
) {
    val sent: NoteResult.Sent? get() = result as? NoteResult.Sent
}

/**
 * The street photo viewer (web: street/StreetViewer.tsx): near `at` (a place's name, or null
 * from the map's layer); `load` DONE without a picture: none near.
 */
data class StreetUi(val at: LngLat, val server: String, val name: String? = null, val picture: StreetPicture? = null, val load: Load = Load.LOADING)

/** "Reachable within 15 min by bike" around a place (web: reach/ReachPanel.tsx). */
data class ReachUi(
    val place: Place,
    val mode: TravelMode,
    val minutes: Int = REACH_DEFAULT_MINUTES,
    val load: Load = Load.LOADING,
    val area: List<Rings> = emptyList(),
    /** By public transport (`mode` is then the one for the other tabs): the time chosen to leave at, null: now. */
    val transit: Boolean = false,
    val time: Long? = null,
    /** From when one leaves, for an hour, and where that gets one. */
    val leaving: Long = 0,
    val transitArea: TransitArea? = null,
    /** What else than an error it was: a busy server, or one that doesn't know this yet. */
    @param:StringRes val refusal: Int? = null,
)

/** What a search result is used for (`VIA`: a stop on the way, see `UiState.viaIndex`). */
enum class SearchTarget { EXPLORE, FROM, TO, VIA }

/** Panels that show the map of the past: where it is then is not where the user left off. */
private val PAST = setOf(Panel.TIMELINE, Panel.DRIVE)

enum class Load { IDLE, LOADING, DONE, ERROR }

/** The matrix request, including the mode and just the options the router uses. */
data class MeetingKey(val people: List<LngLat?>, val costing: JsonObject)

data class MeetingSearch(
    val key: MeetingKey,
    val load: Load = Load.LOADING,
    /** Empty when no venues were found, null when none had a route for everyone. */
    val places: List<MeetingPlace>? = emptyList(),
)

/** An Outing's plan: being asked, there, or why not (no start known, no way there, failed). */
enum class OutingStatus { IDLE, BUSY, DONE, NO_START, NO_APPROACH, NO_RETURN, FAILED }

/** A Tour being designed to a goal on its card (web: outing/DesignTour.tsx). */
data class TourDesign(
    val goal: Place,
    val approach: ApproachMode,
    /** BUSY, DONE, NO_START or FAILED. */
    val status: OutingStatus = OutingStatus.BUSY,
    val suggestions: List<TourSuggestion> = emptyList(),
    /** Starts found near the goal (with none of them a connection there and back: says so). */
    val starts: Int = 0,
    /** Where the trips leave: their times are on the clock there. */
    val home: LngLat? = null,
)

/** Stages being asked, there, or why not (no home known, failed, the service has no hiking routes). */
enum class HikesStatus { BUSY, DONE, NO_START, FAILED, UNAVAILABLE, UNKNOWN_ROUTE }

/**
 * Hikes by public transport (web: outing/HikesPanel.tsx): Stages of waymarked routes reached from
 * home, or of one `route` picked on the map. `length` and `travel` index [STAGE_LENGTHS] and
 * [TRAVEL_TIMES]; `timeMs`: the day of the hike.
 */
data class HikesUi(
    val timeMs: Long,
    val route: HikesRoute? = null,
    val length: Int = 1,
    val travel: Int = 1,
    val status: HikesStatus = HikesStatus.BUSY,
    val stages: List<Stage> = emptyList(),
)

enum class RouteLoad { IDLE, LOCATING, LOADING, READY, NO_ROUTE, TOO_FAR, OUTSIDE_REGION, ERROR, BUSY, NO_LOCATION }

/**
 * Whether the routes of before stay on the panel, dimmed, while new ones are on their way (an
 * option was changed): also while a position is waited for first, which can take a minute.
 */
fun keepsRoutesShown(load: RouteLoad, routes: Int, transit: Boolean): Boolean =
    !transit && routes > 0 && (load == RouteLoad.LOADING || load == RouteLoad.LOCATING)

/**
 * Cuisine, filters and notes a search asked of the nearby list (core/model/QueryIntent.kt; web:
 * `nearbyIntent`). `cuisineLabel`: the word typed for it ("Pizza", "Döner"). OPEN is `NearbyHours.Now`.
 */
data class NearbyAsk(
    val cuisine: Cuisine? = null,
    val cuisineLabel: String = "",
    val filters: List<Filter> = emptyList(),
    val notes: List<Note> = emptyList(),
    val cuisineOn: Boolean = true,
    val off: Set<Filter> = emptySet(),
) {
    val activeCuisine: Cuisine? get() = cuisine.takeIf { cuisineOn }
    val activeFilters: List<Filter> get() = filters.filter { it != Filter.OPEN && it !in off }
}

/** A comparison belongs to one trip and routing source, across changes of the selected tab. */
data class ModeTimeTrip(
    val points: List<LngLat>,
    val options: RouteOptions,
    val planned: PlannedTime?,
    val server: String,
    val phoneGraphs: List<String>,
)

enum class NavCamera { FOLLOW, OVERVIEW, FREE }

data class UiState(
    /** The panels opened on top of each other; the last is shown, "back" drops it. */
    val stack: List<Panel> = listOf(Panel.HOME),
    /** The list of saved places that SAVED_LIST shows. */
    val savedList: String? = null,
    val query: String = "",
    /** Queries like "Köln Apotheke" whose Köln was found to be a town (`ParsedQuery.guess`). */
    val townQueries: Set<String> = emptySet(),
    val results: List<Place> = emptyList(),
    val searchLoad: Load = Load.IDLE,
    /** The results are the phone's own (its downloaded regions), not the server's. */
    val resultsFromPhone: Boolean = false,
    /** Search failed while offline, and no downloaded region has a search index: Offline maps would help. */
    val searchNeedsRegion: Boolean = false,
    val searchTarget: SearchTarget = SearchTarget.EXPLORE,
    val sharedDirections: Incoming.SharedDirections? = null,
    /**
     * The place a search and the categories look around (opened from its card: "near
     * Nordsee"); null: around where the map looks.
     */
    val near: Place? = null,
    /** The place of the place card. */
    val place: Place? = null,
    /** What the servers know about it: photos, a description, the weather, departures. */
    val placeExtras: PlaceExtras = PlaceExtras(),
    /** Expanded "At this place", retained while looking at one of its results. */
    val directory: VenueDirectory? = null,
    /** The categories of the "nearby" list: one or more, chosen by their chips (web: `categories`). */
    val categories: List<ListedKind> = emptyList(),
    val categoryPlaces: List<Place> = emptyList(),
    val categoryLoad: Load = Load.IDLE,
    val categoryFromPhone: Boolean = false,
    /** A wide parking search also uses stored counts on refresh, even if its rows cluster together. */
    val categoryParkingCachedOnly: Boolean = false,
    /** Live counts of the list's charging stations and car parks, by place id. */
    val categoryLive: CategoryLive = CategoryLive(),
    /** Open-review summaries of the list's places, by id (only those with reviews). */
    val categoryRatings: Map<String, ReviewSummary> = emptyMap(),
    /** The list's gas stations: each one's price of the fuel the list shows, or the country's cap. */
    val categoryFuel: Map<String, FuelBadge> = emptyMap(),
    /** The charging list's plug and power filters. */
    val chargerFilters: Set<ChargerFilter> = emptySet(),
    /** Null includes places without known opening hours. */
    val nearbyHours: NearbyHours? = null,
    /** What a search asked of the list ("vegan pizza with a terrace"): chips, each on or off. */
    val nearbyAsk: NearbyAsk? = null,
    /** The map was moved by hand since the list was searched around the view: "Search this area". */
    val categoryMoved: Boolean = false,
    /** Where the list looked (for the relevance order's distances). */
    val categoryAt: LngLat? = null,
    /** The chips made from the results' tags (cuisine, vegan, outdoor seating …; web: `filters`). */
    val nearbyFilters: Set<NearbyFilter> = emptySet(),
    /** Nearest first, though the categories put notable places first (web: `nearestFirst`). */
    val nearestFirst: Boolean = false,
    /** Someone's live location being watched (opened from their link). */
    val liveView: LiveViewUi? = null,
    /** Start of the trip; null = the device's position. */
    val from: Place? = null,
    val to: Place? = null,
    /** Stops on the way, in the order they are driven to. */
    val via: List<Place> = emptyList(),
    /** The direction of the last generated round trip. */
    val loopBearing: Double = 45.0,
    /** The stop the search replaces; null: it adds one. */
    val viaIndex: Int? = null,
    /** "Optimise stop order": being asked (`LOADING`), or it failed (`ERROR`). */
    val optimizeLoad: Load = Load.IDLE,
    val routes: List<Route> = emptyList(),
    /** Where the displayed routes were requested from, before the router snapped the start. */
    val routesFrom: LngLat? = null,
    /** A retained preview loses its server on a switch. Don't send its shape or paging cursor again. */
    val routeServer: String? = null,
    val selectedRoute: Int = 0,
    /** `LOADING` with routes: the ones on the screen are being replaced (options changed). */
    val routeLoad: RouteLoad = RouteLoad.IDLE,
    /** With an `ERROR` of routes, a search or an area: the server has had enough of this connection for now. */
    val tooManyRequests: Boolean = false,
    /** With OUTSIDE_REGION: the country without our roads, if known. */
    val outsideCountry: String? = null,
    /** With TOO_FAR: the router's limit in metres, if it named one. */
    val tooFarM: Double? = null,
    /** Public transport: the connections found. */
    val transitSearch: TransitSearch? = null,
    /** Direct shared rides, kept separate so Back restores the bike routes or connections. */
    val rentals: TransitPlan? = null,
    val rentalLoad: Load = Load.IDLE,
    /** The connection that is open (its legs are on the map). */
    val itinerary: TransitItinerary? = null,
    /** The trip's options when they differ from the phone's, including edits made on this trip. */
    val linkOptions: RouteOptions? = null,
    /** Fuel chosen for a different car on a shared trip. The phone's fuel belongs to its named car. */
    val linkFuel: CarFuel? = null,
    /**
     * A designed Tour, a two-wheeler intent or a truck link that needs correction keeps its
     * options on this trip even when edited. For other links the phone remembers just the edits.
     */
    val tripOnly: Boolean = false,
    /**
     * An imported GPX track (or a junction trip) the route follows, from its first point to its
     * last; it counts while start and destination are its ends (web: state.tsx `activeTrack`).
     */
    val track: FollowedTrack? = null,
    /** Local GPX preview, separate from the route that directions may calculate. */
    val gpxPreview: List<GpxTrack>? = null,
    /** Keep the last search for Back from a place card. */
    val meeting: MeetingSearch? = null,
    /** When to leave, or to arrive (`arriveBy`), epoch ms; null: now. An Outing's is its Approach's. */
    val tripTime: Long? = null,
    val arriveBy: Boolean = false,
    /** An Outing around the walk or ride, which is its Tour (web: state.tsx `outing`). */
    val outing: OutingSettings? = null,
    /** The way there and back for the selected route, and how asking for it went. */
    val outingPlan: OutingPlan? = null,
    val outingStatus: OutingStatus = OutingStatus.IDLE,
    /** Where the Outing being planned starts: the chosen place, Home, or the device's position. */
    val outingStart: Place? = null,
    /** "Hike up here" on a goal's card: the Tours proposed to it. */
    val tourDesign: TourDesign? = null,
    /** Hikes by public transport (Panel.HIKES). */
    val hikes: HikesUi? = null,
    /** Traffic reports on the selected route (cars). */
    val incidents: List<TrafficEvent> = emptyList(),
    /** Official weather warnings along the selected route. */
    val routeWarnings: WarningsResponse? = null,
    /**
     * How long the trip takes in each mode, for the tabs ("CAR", "BIKE", "WALK", "TRANSIT"):
     * missing = not known (yet), null = no route that way (web: `useModeDurations`).
     */
    val modeTimes: Map<String, ModeTime?> = emptyMap(),
    /** The trip `modeTimes` were asked for (it goes with them when the panels are cleared). */
    val modeTimesFor: ModeTimeTrip? = null,
    /** A car trip planned ahead: the roadworks and closures scheduled on the route then. */
    val planned: List<TrafficEvent> = emptyList(),
    /** Those couldn't be looked up (all or part of the route). */
    val plannedFailed: Boolean = false,
    /** Search along the selected route: what was asked for, and what was found. */
    val along: AlongSearch? = null,
    /** An electric car's charging stops for the selected route (null: not electric, or not asked). */
    val ev: EvPlan? = null,
    val event: TrafficEvent? = null,
    val eventLoad: Load = Load.IDLE,
    /** While navigating: the closure or roadworks tapped on the map, in a card over it (no panels then). */
    val navEvent: TrafficEvent? = null,
    val navEventLoad: Load = Load.IDLE,
    /** The map keeps the device's position in the middle. */
    val following: Boolean = false,
    /** A gesture takes the camera out of both following and route overview. */
    val navCamera: NavCamera = NavCamera.FOLLOW,
    /** Directions opened after arrival, waiting for permission to end the trip on screen. */
    val nextTrip: Incoming.Directions? = null,
    /** The sheet is folded down to its title, to see more map (phones). */
    val collapsed: Boolean = false,
    /** Maps and routes come from the phone: offline mode is on, or there is no connection. */
    val offline: Boolean = false,
    /** Offline mode is on and there is a connection: the map's offline badge can switch it off. */
    val canGoOnline: Boolean = false,
    /** The file of the downloaded region the map is drawn from while offline (none on the phone: null). */
    val offlineMap: String? = null,
    /** That region contains the middle of the view (else it is the nearest one, beside the view). */
    val offlineCovered: Boolean = false,
    /** The regions the server offers for download (null: not asked yet, or no answer). */
    val offlineAvailable: List<OfflineRegion>? = null,
    /** The last settled frame in the offline area picker, also across rotation. */
    val offlineBox: OfflineBox? = null,
    val offlineLoad: Load = Load.IDLE,
    /** A region the server offers for where the map is, not on the phone yet: offered on the map. */
    val offlineOffer: OfflineRegion? = null,
    /** The reachable area around a place (its panel). */
    val reach: ReachUi? = null,
    /** The points of a distance being measured: taps on the map add points (web: state.tsx `measure`). */
    val measure: List<LngLat>? = null,
    /** "Add a missing place": its pin (web: state.tsx `addPlace`). */
    val addPlace: AddPlaceUi? = null,
    /** "Move" on the parked car's card is on (web: parked.ts `moving`). */
    val movingParked: Boolean = false,
    /** The traffic feeds and how fresh they are (the traffic panel); null until they came. */
    val trafficSources: SourcesResponse? = null,
    /** The last look at them failed. */
    val trafficSourcesFailed: Boolean = false,
    /** The countries with a working live traffic feed (for "no delays known"); null: not known (yet). */
    val trafficCountries: Set<String>? = null,
    /** The street photo viewer, while open. */
    val street: StreetUi? = null,
    /** The day of the timeline on the screen (its panel). */
    val timeline: TimelineDay? = null,
    /** The recorded drives; null: not read yet. */
    val drives: List<DriveSummary>? = null,
    /** The one on the screen (its panel). */
    val drive: DriveUi? = null,
    /** The panel is beside the map (`PaneLayout.Side`), not over it. */
    val sidePanel: Boolean = false,
    /** The whole card of a place opened over a trip was asked for, not only the small one. */
    val placeDetails: Boolean = false,
) {
    val panel: Panel get() = stack.last()
    /** A card opened over the trip being planned, which stays on the map (web: `overTrip`). */
    val overTrip: Boolean get() = panel == Panel.PLACE && stack.getOrNull(stack.size - 2) in ROUTE_PANELS
    /** Such a card is a small one on the map where the trip's panel has room beside it (web: `tripCard`). */
    val tripCard: Boolean get() = sidePanel && overTrip && !placeDetails
    /** Whether its place can become a stop: direct rentals go from start to destination only. */
    val takesCardStop: Boolean get() = overTrip && to != null && Panel.RENTALS !in stack
    /** What the panel shows: beside a small card still the trip. */
    val besideCard: UiState get() = if (tripCard) copy(stack = stack.dropLast(1)) else this
    /** A tap on the map puts the parked car there (not from its small card, which doesn't say so). */
    val movesCar: Boolean get() = movingParked && panel == Panel.PLACE && !tripCard && place?.id == PARKED_ID
    val visiblePlan: TransitPlan? get() = if (Panel.RENTALS in stack) rentals else transit
    val arrivalDeadline get() = tripTime.takeIf { arriveBy }
    val defaultTrip get() = transitSearch?.suggested?.takeIf { Panel.RENTALS !in stack } ?: visiblePlan?.groups?.firstOrNull()?.preferredTrip(arrivalDeadline) ?: visiblePlan?.walk
    val route: Route? get() = routes.getOrNull(selectedRoute)

    /** The trip's points for `missedStops`: "Your location" and each round-trip point keep their slot. */
    fun stopsToReach(roundTripPoint: String): List<LngLat?> =
        listOf(from?.lngLat ?: routesFrom) + via.map { it.toReach(roundTripPoint) } + to?.lngLat

    val transit get() = transitSearch?.results
    val transitPaging get() = transitSearch?.page?.status == PageStatus.LOADING

    /** "My location" stands for itself, not for where the phone is just now. */
    fun meetingKey(prefs: Prefs): MeetingKey? {
        val options = linkOptions ?: prefs.routing
        if (prefs.transit || (prefs.mode == TravelMode.CAR && options.invalidTruck)) return null
        val people = listOf(from?.lngLat) + via.map { it.lngLat } + listOf(to?.lngLat)
        return MeetingKey(people, costingOptions(prefs.mode, options, live = true))
    }

    /** The list, its status and the numbered pins all belong to the same request. */
    fun meetingShown(prefs: Prefs): MeetingSearch? = meeting?.takeIf { it.key == meetingKey(prefs) }

    /** The track the trip follows, while start and destination are its ends and there are no stops. */
    val activeTrack: FollowedTrack?
        get() = track?.takeIf { t -> via.isEmpty() && from?.lngLat == t.points.first() && to?.lngLat == t.points.last() }

    /** The first of the list's categories (its panel is open with at least one). */
    val category: ListedKind? get() = categories.firstOrNull()

    /** Notable places first: only where people choose (restaurants, sights), not for a cash machine. */
    val categoryRanked: Boolean get() = categories.isNotEmpty() && categories.all { it.ranked }

    /** The places that pass the hours and plug filters: what the tag chips are made from. */
    fun categoryFilterBase(now: Long): List<Place> {
        if (nearbyHours == null && chargerFilters.isEmpty()) return categoryPlaces
        val at = nearbyHours?.at(now)
        return categoryPlaces.filter { p ->
            (at == null || (p.facility?.report?.working != false && p.isOpenAt(at))) &&
                // the plug filters are the charging stations': the other kinds stay
                (chargerFilters.isEmpty() || Category.CHARGING !in categories || !chargingRow(p, categories) || matchesCharger(p.tags, chargerFilters))
        }
    }

    /** Keep distance order for fitting the map to the nearest visible places. */
    fun categoryFiltered(base: List<Place>): List<Place> =
        if (nearbyFilters.isEmpty()) base else base.filter { matchesFilters(it, nearbyFilters) }

    /** The list's places that pass its filters, in its order (web: CategoryPanel.tsx `visible`). */
    fun categoryShown(base: List<Place>): List<Place> {
        val shown = categoryFiltered(base)
        val at = categoryAt
        return if (categoryRanked && !nearestFirst && at != null) byRelevance(shown, { it.tags }, { distanceM(at, it.lngLat) }) else shown
    }
}

enum class LiveViewStatus { LOADING, LIVE, ENDED, INVALID, OTHER_SERVER }

/** A shared live location on the map (web: live/LiveShare.tsx `LiveViewer`). */
data class LiveViewUi(
    val link: LiveLink?,
    val status: LiveViewStatus = LiveViewStatus.LOADING,
    val position: LivePosition? = null,
    /** The map follows the position until it is moved by hand. */
    val following: Boolean = true,
)

/** Starting a share: what went wrong, if anything. */
enum class LiveStart { IDLE, STARTING, FAILED, NO_LOCATION }

/** Keep the connector groups so switching plugs updates the badge without another request. */
data class CategoryLive(
    val parking: Map<String, LiveCount> = emptyMap(),
    val charging: Map<String, ChargeLocation> = emptyMap(),
) {
    fun counts(filters: Set<ChargerFilter>): Map<String, LiveCount> {
        if (charging.isEmpty()) return parking
        return buildMap {
            putAll(parking)
            for ((id, loc) in charging) {
                val a = availability(loc, filters) ?: continue
                put(id, LiveCount(a.free, a.total, parking = false, source = loc.source))
            }
        }
    }
}

/**
 * "2 of 4 free" at a charging station or a car park (`total` null: a car park that counts no
 * total). `source`: the charging feed's id ("bfe") or the parking credit including its publisher.
 */
data class LiveCount(
    val free: Int,
    val total: Int?,
    val parking: Boolean,
    val source: String? = null,
    val standardSpacesFor: String? = null,
)

/**
 * A gas station's price in the list: its own (`station`'s, with its publisher `feed` unless it
 * is MTS-K), or the country's maximum price (`max`).
 */
data class FuelBadge(
    val kind: String, val price: Double, val max: Boolean, val source: String,
    val station: FuelStation? = null, val feed: FuelSource? = null,
)

/**
 * A charging station's, car park's or gas station's live state on its card, asked for again
 * while the card is open: `fuel` its own prices, else `fuelMax` the country's caps (BE, LU).
 */
data class PlaceLive(
    /** When this card asked for its answer, independent of the operator's last change. Null after a failed check. */
    val requestedAtMs: Long? = null,
    val charger: ChargeLocation? = null,
    val chargerFetched: String? = null,
    val parking: ParkingSite? = null,
    /** How full the car park usually is (learnt from the operator's counts). */
    val parkingTypical: ParkingTypical? = null,
    /** How busy another place is, where its operator publishes counts. */
    val occupancy: VenueOccupancy? = null,
    val fuel: FuelStation? = null,
    /** Who publishes `fuel`; none for MTS-K's. */
    val fuelSource: FuelSource? = null,
    val fuelMax: FuelMaxPrices? = null,
)

/** The parked car as a place to show and go to. */
fun parkedPlace(parked: ParkedCar, name: String, since: String) =
    Place(id = PARKED_ID, name = name, lngLat = parked.lngLat, address = since, category = "amenity=parking")

fun isChargingStation(place: Place) = place.category == "amenity=charging_station"

/** The public transport tab's key in `UiState.modeTimes`. */
const val TRANSIT_TAB = "TRANSIT"

/** A charging station of a "nearby" list (with charging alone: every row). */
fun chargingRow(place: Place, categories: List<ListedKind>) =
    categories == listOf(Category.CHARGING) || (Category.CHARGING in categories && isChargingStation(place))

/** A car park of a "nearby" list (with parking alone: every row). */
fun parkingRow(place: Place, categories: List<ListedKind>) =
    categories == listOf(Category.PARKING) || (Category.PARKING in categories && isCarPark(place))

/** A gas station of a "nearby" list (with gas stations alone: every row). */
fun fuelRow(place: Place, categories: List<ListedKind>) =
    categories == listOf(Category.FUEL) || (Category.FUEL in categories && isFuelStation(place))

fun isCarPark(place: Place) = place.category == "amenity=parking" || place.id.startsWith("rdw:") || place.id.startsWith("gent:") || place.id.startsWith("vdl:") || place.id.startsWith("city:") || place.id.startsWith("mobidata-bw:")

/**
 * Charging stops for `route` (web: EvStops.tsx). `LOADING`: being looked for; `DONE` with
 * `stops` null: no fast charger found for part of the route; `ERROR`: the chargers could not
 * be looked up. `needed` false: the range covers the trip. `ready`: heights and weather have
 * answered, or won't. Before that `trip` is of a flat road at 10°.
 */
data class EvPlan(
    val route: Route, val trip: TripUse, val needed: Boolean, val ready: Boolean = false,
    val load: Load = Load.LOADING, val stops: List<ChargingStop>? = null, val charged: List<ChargingPlace> = emptyList(),
) {
    // Keep the range warning when its route stays on screen. An empty list means the
    // driver's own waypoints already cover the route, independent of the station feed.
    // Heights and weather that haven't answered won't any more.
    fun withoutServerSuggestions() =
        if (!needed || stops?.isEmpty() == true) copy(load = Load.DONE, ready = true)
        else copy(load = Load.ERROR, stops = null, ready = true)
}

/** How often the rain radar's frames are asked for again (web: RadarLayer.tsx REFRESH_MS). */
const val RADAR_REFRESH_MS = 5 * 60_000L

/** How long a frame of the rain radar stays on the screen while it plays. */
const val RADAR_STEP_MS = 1_000L

/**
 * The rain radar while it is on: its frames (null: on their way, or `failed`), the one picked
 * (null: the latest measured), and whether it plays through them.
 */
data class RadarUi(val frames: RadarFrames? = null, val failed: Boolean = false, val selected: String? = null, val playing: Boolean = false) {
    val frame: RadarFrame?
        get() = frames?.let { f -> f.frames.firstOrNull { it.id == selected } ?: f.frames.firstOrNull { it.id == f.now } ?: f.frames.lastOrNull() }
}

/** How often the air quality layer's stations are asked for again (web: AirQualityLayer.tsx REFRESH_MS). */
const val AIR_REFRESH_MS = 15 * 60_000L

/** As on the warnings layer, ask again when the service next checks MeteoAlarm. */
private const val WARNINGS_REFRESH_MS = 4 * 60_000L

/**
 * The air quality layer while it is on: the stations (null: on their way, or `failed`) and
 * when they were last asked for (what "old" is measured from, also after a failed refresh:
 * readings kept from before a pause are faded as what they are). 0: not yet.
 */
data class AirUi(val stations: List<AirStation>? = null, val failed: Boolean = false, val atMs: Long = 0)

/** Panels of a route being planned or looked at. */
internal val ROUTE_PANELS = setOf(Panel.DIRECTIONS, Panel.STEPS, Panel.RENTALS, Panel.TRANSIT_TRIP, Panel.FOLLOWING)

/** The reachable area's colours and the measured line's (web: ReachPanel.tsx, MeasureTool.tsx). */
private const val REACH_FILL = "#16a34a"
private const val REACH_LINE = "#15803d"

/** One area lies in the other (the closer, the darker), each with its minutes on the edge: not by colour alone. */
private fun reachSketch(step: TransitArea.Step, minutes: Int, label: String): List<Sketch> =
    step.polygons.map { Sketch.Area(it, "reach", REACH_FILL, 0.18f, outline = REACH_LINE, width = if (step.minutes < minutes) 1f else 2f) } +
        Sketch.Label(step.label, label, "reach", REACH_LINE)

private const val MEASURE_COLOR = "#111827"

sealed interface CameraCommand {
    data class FlyTo(val at: LngLat, val zoom: Double?) : CameraCommand
    /** There at once: no views on the way (leaving a watched sharer's area). */
    data class JumpTo(val at: LngLat, val zoom: Double) : CameraCommand
    data class Fit(val box: BBox) : CameraCommand
    data object Overview : CameraCommand
    data object ResetNorth : CameraCommand
    data class ZoomBy(val delta: Double) : CameraCommand
    /** Into the part of the map the panels leave free, if it isn't (a place tapped on the map). */
    data class Reveal(val at: LngLat) : CameraCommand
}

/** Places along the selected route (web: directions/AlongRoute.tsx): of a kind, or of what was typed (`text`). */
data class AlongSearch(
    val category: Category?,
    val text: String? = null,
    val load: Load = Load.LOADING,
    /** Why it failed: too many requests from this connection. */
    val tooManyRequests: Boolean = false,
    val places: List<AlongPlace> = emptyList(),
    /** How many there are; the listed ones are spread over the route. */
    val total: Int = 0,
    /** False: not all of the route could be searched. */
    val complete: Boolean = true,
    /** Seconds each place (by id) adds to the trip, as they become known; null: the router knows no way there. */
    val detours: Map<String, Double?> = emptyMap(),
)

/** The kinds of place to look for along a route, by travel mode (web: AlongRoute.tsx `BY_MODE`). */
fun alongCategories(mode: TravelMode): List<Category> = when (mode) {
    TravelMode.CAR -> listOf(
        Category.FUEL, Category.CHARGING, Category.RESTAURANT, Category.CAFE, Category.PARKING, Category.TOILETS,
        Category.SUPERMARKET, Category.HOTEL, Category.PHARMACY, Category.ATM, Category.SIGHTS,
    )
    TravelMode.BIKE -> listOf(
        Category.CAFE, Category.RESTAURANT, Category.SUPERMARKET, Category.TOILETS, Category.HOTEL, Category.PHARMACY, Category.SIGHTS,
    )
    TravelMode.WALK -> listOf(
        Category.CAFE, Category.RESTAURANT, Category.SUPERMARKET, Category.TOILETS, Category.PHARMACY, Category.HOTEL, Category.SIGHTS,
    )
}

/** Filled in piece by piece as the answers arrive; `id` says which place they are of. */
data class PlaceExtras(
    val id: String? = null,
    /** The server that supplied this card's signed image paths. */
    val server: String = "",
    val onlineMedia: PlaceMedia? = null,
    /** A downloaded excerpt, kept separate from the places service's answer. */
    val downloaded: PlaceDescription? = null,
    val forecast: Forecast? = null,
    /** Official weather warnings at the place. */
    val warnings: WarningsResponse? = null,
    /** The air quality at the nearest measuring station. */
    val air: AirQuality? = null,
    /** Live availability of a charging station, free spaces of a car park. */
    val live: PlaceLive = PlaceLive(),
    /** Open reviews (Mangrove); null: none asked for, or no answer. */
    val reviews: ReviewsResponse? = null,
    /** What was just published here, in words (a string resource): it stands alone until the new list is there. */
    val reviewDone: Int? = null,
    /** The shops and services inside a venue ("At this place"); null: none, or not a venue. */
    val inside: Inside? = null,
) {
    val media = if (downloaded == null) onlineMedia else (onlineMedia ?: PlaceMedia()).copy(description = downloaded)
}

data class VenueDirectory(
    val venue: Place,
    val inside: Inside,
    val parent: VenueDirectory? = null,
    val query: String = "",
    val kind: InsideKind? = null,
)

/** Where "floor plan" shows a venue: past the indoor maps' first zoom (MapController's INDOOR_MIN_ZOOM). */
private const val INDOOR_FLOOR_ZOOM = 17.5

/** More stops than this make no trip anyone plans on a phone (and the router's answer slow). */
const val MAX_STOPS = MAX_VIA_STOPS

/** One-off things to tell the user (a snackbar). */
/** From this zoom on the map is at a place, not a country: a region there is offered. */
private const val OFFER_MIN_ZOOM = 9.0

/** How long a card without tags waits for them before it asks for photos (web: PlaceMedia.tsx). */
private const val PROVISIONAL_WAIT_MS = 400L

/** Give fast answers (including a first photo) a chance to avoid a disk read. */
private const val DESCRIPTION_WAIT_MS = 280L

/** What was just taken away or put together, said in words (`text` with `args`), and what "Undo" puts back. */
class Removal(
    @StringRes val text: Int,
    val args: List<String> = emptyList(),
    /** The saved places before and after it (core/model/Lists.kt `withUndone`). */
    val before: List<SavedPlace> = emptyList(),
    val after: List<SavedPlace> = emptyList(),
    val removedHidden: Set<String> = emptySet(),
    val recent: List<Place> = emptyList(),
)

enum class Notice { NO_LOCATION, LOCATION_OFF, LOCATION_REFUSED, SERVER_SAVED, TRIP_RUNNING, LOCAL_NETWORK_REFUSED, TRANSFER_NONE, LOOKUP_FAILED, LOOKUP_NOTHING, PLACE_NOT_FOUND, UNSUPPORTED_LINK, SAVED_FULL, SAVED_NOT_STORED }

class AppViewModel(app: Application) : AndroidViewModel(app) {
    private val c = (app as OwmApp).container

    val prefs = c.settings.prefs

    // The camera is read once by MapEvents.onReady. Moving it should not recompose the screen.
    val screenPrefs = prefs.map { it.copy(camera = null) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, prefs.value.copy(camera = null))
    val places = c.places.places

    /** The regions on this phone, and the one that is being downloaded. */
    val offlineRegions = c.offline.installed
    val offlineDownload = c.offline.download

    /** The areas around recent routes, the one on its way, and the one asked about (mobile data). */
    val routeAreas = c.routeAreas.areas
    val routeAreaDownload = c.routeAreas.download
    val routeAreaOffer = c.routeAreas.offer

    fun acceptRouteArea() = c.routeAreas.accept()
    fun declineRouteArea() = c.routeAreas.decline()
    fun cancelRouteArea() = c.routeAreas.cancel()
    fun deleteRouteArea(area: OfflineRegion) {
        c.routeAreas.delete(area)
    }

    /** What is on the phone of downloads that were stopped, by region id (bytes). */
    val offlineBegun = c.offline.begun

    /** The same of another server than the one set now: only to be thrown away here. */
    val offlineBegunElsewhere = c.offline.begunElsewhere
    val nav = c.navigation.state

    /** No on-device voice for the language: the navigation banner says so. */
    val voiceUnavailable = c.navigation.voiceUnavailable

    /** The device's position; collected only while the screen shows (no GPS in the background). */
    val fixes: SharedFlow<Fix> = c.location.fixes

    /**
     * The same as the map's dot shows them: held still while the device stands. One dot for the
     * screen, kept while the app is away, so "show my location" centres on it too.
     */
    private val steady = SteadyPosition()
    val shownFixes: SharedFlow<Fix> = fixes.map(steady::add)
        .shareIn(viewModelScope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 3_000, replayExpirationMillis = 0), replay = 1)

    /** Where the phone points (magnetic north); the sensor runs only while this is collected. */
    val headings: Flow<Double?> = c.heading.headings
    val strings get() = c.strings

    private val _ui = MutableStateFlow(UiState())
    val ui: StateFlow<UiState> = _ui.asStateFlow()

    /**
     * Camera moves wait here until a map takes them, each once: a link that opens the app has
     * its place chosen before the map exists.
     */
    private val _camera = Channel<CameraCommand>(capacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val camera: Flow<CameraCommand> = _camera.receiveAsFlow()

    // Like the camera moves, these wait for the screen: a link that starts the app is handled
    // before anything is composed.
    private val _notices = Channel<Notice>(capacity = 4, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val notices: Flow<Notice> = _notices.receiveAsFlow()

    private val _removals = Channel<Removal>(capacity = Channel.CONFLATED)
    val removals: Flow<Removal> = _removals.receiveAsFlow()

    /** Asked when a route needs the device's position and the app may not read it yet. */
    private val _locationRequests = Channel<Unit>(capacity = Channel.CONFLATED)
    val locationRequests: Flow<Unit> = _locationRequests.receiveAsFlow()

    /** Live traffic of the map's view (speeds and reports). */
    private val trafficFeed = TrafficFeed(viewModelScope, c.traffic, c.compute)
    val flow: StateFlow<List<FlowSegment>> = trafficFeed.flow
    val events: StateFlow<List<TrafficEvent>> = trafficFeed.events

    /** Where the map looks, for location-biased search (set by the map as it moves). */
    internal var viewCenter: LngLat? = null
        private set
    private var viewZoom = 6.0
    private var viewTilted = false
    private var viewBounds: BBox? = null

    private var searchJob: Job? = null
    private var navigationSearchJob: Job? = null
    private var suggestions = phoneSuggestions()
    private var placeJob: Job? = null
    private var routeJob: Job? = null
    private var optimizeJob: Job? = null

    /** Earlier and later connections, for both lists. */
    private val transitPages = CoroutineScope(viewModelScope.coroutineContext + SupervisorJob(viewModelScope.coroutineContext.job))
    private var rentalJob: Job? = null
    private var modeComparison: ModeComparison? = null
    private var modeTimesJob: Job? = null
    private var incidentsJob: Job? = null
    private var categoryJob: Job? = null
    private var eventJob: Job? = null

    init {
        // every minute: the newest speeds and reports for the view (the web app's REFRESH_MS)
        viewModelScope.launch {
            while (true) {
                delay(TRAFFIC_REFRESH_MS)
                trafficFeed.refresh(force = true)
            }
        }
    }

    // ---- the rain radar ----------------------------------------------------------------------

    private val _radar = MutableStateFlow(RadarUi())
    val radar: StateFlow<RadarUi> = _radar.asStateFlow()
    private var radarJob: Job? = null
    private var radarPlayJob: Job? = null

    // (after the fields above: an init block runs where it stands, and they must exist by then)
    init {
        syncRadar()
    }

    fun setRadar(on: Boolean) {
        c.settings.update { it.copy(radar = on) }
        syncRadar()
    }

    /** On: the frames now and every five minutes (a frame no longer offered gives way to the newest). */
    private fun syncRadar() {
        radarJob?.cancel()
        radarPlayJob?.cancel()
        _radar.value = RadarUi()
        if (!prefs.value.radar) return
        radarJob = viewModelScope.launch {
            while (true) {
                loadRadarFrames()
                delay(RADAR_REFRESH_MS)
            }
        }
    }

    private suspend fun loadRadarFrames() {
        val frames = c.placeInfo.radarFrames()
        // a refresh that fails keeps the frames there are
        _radar.update { if (frames != null) it.copy(frames = frames, failed = false) else it.copy(failed = it.frames == null) }
    }

    fun retryRadar() {
        _radar.update { it.copy(failed = false) }
        viewModelScope.launch { loadRadarFrames() }
    }

    /** A frame picked on the time bar: playing stops there. */
    fun pickRadarFrame(id: String) {
        radarPlayJob?.cancel()
        _radar.update { it.copy(selected = id, playing = false) }
    }

    fun toggleRadarPlay() {
        radarPlayJob?.cancel()
        if (_radar.value.playing) {
            _radar.update { it.copy(playing = false) }
            return
        }
        _radar.update { it.copy(playing = true) }
        radarPlayJob = viewModelScope.launch {
            while (true) {
                delay(RADAR_STEP_MS)
                _radar.update { r ->
                    val list = r.frames?.frames.orEmpty()
                    val i = list.indexOfFirst { it.id == r.frame?.id }
                    r.copy(selected = list.getOrNull((i + 1) % list.size.coerceAtLeast(1))?.id)
                }
            }
        }
    }

    // ---- the air quality layer ---------------------------------------------------------------

    private val _air = MutableStateFlow(AirUi())
    val air: StateFlow<AirUi> = _air.asStateFlow()
    private var airJob: Job? = null

    init {
        syncAir()
    }

    /**
     * On: the stations now and every quarter hour (the places service polls them hourly).
     * `keep`: the stations there are stay shown until the new ones are there.
     */
    private fun syncAir(keep: Boolean = false) {
        airJob?.cancel()
        _air.update { if (keep) it.copy(failed = false) else AirUi() }
        if (!prefs.value.layers.air) return
        airJob = viewModelScope.launch {
            while (true) {
                loadAirStations()
                delay(AIR_REFRESH_MS)
            }
        }
    }

    private suspend fun loadAirStations() {
        val stations = c.placeInfo.airStations()
        // Keep indexed stations on failure. Sensors require a current grant.
        _air.update {
            if (stations != null) AirUi(stations, failed = false, atMs = now()) else it.copy(
                stations = it.stations?.filter { station -> station.monitorId == null },
                failed = true, atMs = now(),
            )
        }
    }

    fun retryAir() = syncAir(keep = true)

    /** The weather warnings layer (WarningsLayer.kt). */
    val warnings = WarningsFeed(c.placeInfo, viewModelScope, c.compute, ::now)

    /** The wind or temperature layer (ForecastLayer.kt). */
    val forecast = ForecastFeed(c.placeInfo, viewModelScope, c.compute, ::now)

    private val started = MutableStateFlow(false)

    /**
     * The app is on the screen again: stations of more than a quarter hour ago are asked for
     * again (the loop's delay doesn't count while the phone sleeps).
     */
    fun onStarted() {
        started.value = true
        followWalk()
        resumeLiveViewer()
        val at = _air.value.atMs
        // (0: the first answer is still on its way)
        if (prefs.value.layers.air && at > 0 && now() - at > AIR_REFRESH_MS) syncAir(keep = true)
    }

    fun onStopped() {
        started.value = false
        walkJob?.cancel()
        liveJob?.cancel()
    }

    val hasLocationPermission: Boolean get() = c.location.hasPermission

    fun canTimeTrip(fix: Fix): Boolean =
        fix.ageMs() < ROUTE_START_MAX_AGE_MS && (fix.accuracyM ?: Double.MAX_VALUE) <= GUIDANCE_MAX_ACCURACY_M &&
            c.location.hasPrecisePermission && c.location.isEnabled

    suspend fun placeDuration(from: Fix, to: LngLat, settings: Prefs): Double? =
        withTimeoutOrNull(if (isSlowSearch(settings.mode, listOf(from.lngLat, to))) SLOW_SEARCH_TIMEOUT_MS else 10_000L) {
            c.computeForServer(settings.serverUrl) {
                if (canTimeTrip(from)) c.router.placeDuration(from.lngLat, to, settings.mode, settings.routing) else null
            }
        }

    /** The newest position, however old: to centre the map. Routes start from `recentFix()`. */
    fun currentFix(): Fix? = c.location.anyFix()

    /** Freeze the phone's fix at the tap, before any address lookup or further movement. */
    fun locationSnapshot(): Place? {
        val here = if (c.location.hasPermission && c.location.isEnabled) c.location.recentFix() else null
        if (here == null) _notices.trySend(Notice.NO_LOCATION)
        return here?.let { pin(it.lngLat) }
    }

    /** Only an explicit lookup supplies a server. Never replace the pin with the result. */
    suspend fun locationAddress(at: LngLat, server: String? = null): String? = try {
        val found = if (server == null) c.phoneGeocoder.reverse(at)
        else c.computeForServer(server) { c.serverGeocoder.reverse(at) }
        // formatAddress omits the result's own name. Restore a street, never a business.
        val street = found?.name?.takeIf { found.kind == "street" && it != "?" && found.address?.contains(it) != true }
        namesInBothScripts(listOfNotNull(street, found?.address).joinToString(", "), emptyList(), found?.country).ifEmpty { null }
    } catch (_: ApiException) {
        null
    }

    private fun push(panel: Panel) {
        // A place can open over a rental preview. Starting a new trip there replaces the
        // old directions and their detail panels together, including any pending lookup.
        if (panel == Panel.DIRECTIONS) rentalJob?.cancel()
        // opened from the panel beside a small card, or by a tap on the map: the card closes
        if (_ui.value.tripCard) back()
        _ui.update {
            if (panel == Panel.DIRECTIONS) it.copy(
                stack = it.stack.filterNot { p -> p in ROUTE_PANELS } + panel, collapsed = false,
                gpxPreview = null, rentals = null, rentalLoad = Load.IDLE,
            ) else it.copy(stack = it.stack.filterNot { p -> p == panel } + panel, collapsed = false)
        }
    }

    /** Leaves the current panel; false if there is nothing to go back to (the system takes it). */
    fun back(): Boolean {
        val s = _ui.value
        val directory = s.directory
        if (s.panel == Panel.PLACE && directory != null) {
            if (s.place?.id == directory.venue.id) _ui.update { it.copy(directory = directory.parent, collapsed = false) }
            else showPlace(directory.venue, directory = directory)
            return true
        }
        // the small card the details were opened from
        if (s.sidePanel && s.overTrip && s.placeDetails) {
            designJob?.cancel()
            _ui.update { it.copy(placeDetails = false, tourDesign = null) }
            return true
        }
        // back from "Search this area" in a place's list: that list again (web: its own history page)
        val from = areaFrom
        if (s.panel == Panel.CATEGORY && s.near == null && from != null) {
            areaFrom = null
            val (place, categories) = from
            val (center, zoom) = searchCenter(place)
            val at = center ?: place.lngLat
            categoryCenter = at to zoom
            // its categories as they were then (one added in the area belongs to the area)
            _ui.update {
                it.copy(
                    near = place, categories = categories, categoryPlaces = emptyList(), categoryLoad = Load.LOADING, categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(), categoryMoved = false,
                    chargerFilters = if (Category.CHARGING in categories) it.chargerFilters else emptySet(), nearbyFilters = emptySet(),
                )
            }
            loadCategory(categories, place, at, zoom, fit = true)
            return true
        }
        // from the list with shared bikes to where one was in the first one (web: its own history page)
        if (s.panel == Panel.DIRECTIONS && s.transitSearch?.sharing?.from != null) {
            updateSharing { it.copy(from = null) }
            _ui.update { it.copy(collapsed = false) }
            return true
        }
        if (s.stack.size <= 1) return false
        val left = s.panel
        if (left == Panel.SEARCH) closeSearch()
        if (left == Panel.CATEGORY) areaFrom = null
        if (left == Panel.PLACE) designJob?.cancel()
        if (left == Panel.HIKES) hikesJob?.cancel()
        if (left == Panel.RENTALS) rentalJob?.cancel()
        _ui.update {
            var next = it.copy(stack = it.stack.dropLast(1), collapsed = false)
            next = when (left) {
                // what the card had loaded goes with it: opened again, it asks again (the
                // weather of this morning, or photos that didn't arrive in a dead zone)
                // (and the Tours designed to it)
                Panel.PLACE -> next.copy(place = null, placeExtras = PlaceExtras(), tourDesign = null)
                Panel.DIRECTIONS -> next.copy(
                    gpxPreview = null,
                    routes = emptyList(), routeLoad = RouteLoad.IDLE, incidents = emptyList(), along = null, to = null, from = null,
                    modeTimes = emptyMap(), modeTimesFor = null,
                    via = emptyList(), transitSearch = null, itinerary = null, tripTime = null, arriveBy = false, outing = null,
                    linkOptions = null, linkFuel = null, tripOnly = false,
                )
                Panel.TRANSIT_TRIP -> next.copy(itinerary = null)
                Panel.RENTALS -> next.copy(rentals = null, rentalLoad = Load.IDLE)
                Panel.CATEGORY -> next.copy(categories = emptyList(), categoryPlaces = emptyList(), categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(), chargerFilters = emptySet(), nearbyHours = null, categoryMoved = false, nearbyFilters = emptySet(), nearestFirst = false, nearbyAsk = null)
                Panel.EVENT -> next.copy(event = null)
                Panel.SEARCH -> next.copy(query = "", results = emptyList(), searchLoad = Load.IDLE, sharedDirections = null)
                Panel.REACH -> next.copy(reach = null)
                Panel.MEASURE -> next.copy(measure = null)
                Panel.ADD_PLACE -> next.copy(addPlace = null)
                Panel.TIMELINE -> next.copy(timeline = null)
                Panel.DRIVES -> next.copy(drives = null)
                Panel.DRIVE -> next.copy(drive = null)
                Panel.HIKES -> next.copy(hikes = null)
                else -> next
            }
            next
        }
        if (left == Panel.DIRECTIONS) stopPreview()
        if (left == Panel.PLACE) stopPlaceLoading()
        if (left == Panel.CATEGORY) categoryJob?.cancel()
        if (left == Panel.REACH) {
            reachJob?.cancel()
            setSketch("reach", emptyList())
        }
        if (left == Panel.MEASURE) setSketch("measure", emptyList())
        if (left == Panel.TIMELINE) leaveTimeline()
        if (left == Panel.DRIVE) leaveDrive()
        // back from what was looked for around a place (whose card a result of it replaced):
        // that place again, not the bare map (as the web app); "pizza near me": no place
        val near = s.near
        if ((left == Panel.CATEGORY || left == Panel.SEARCH) && near != null && !near.isMyLocation && _ui.value.panel == Panel.HOME) {
            showPlace(near)
            return true
        }
        // Back from one of a category's places. If the list is about to fit
        // its final rows, let that be the only camera move.
        if (left == Panel.PLACE && _ui.value.panel == Panel.CATEGORY && pendingFeed?.fitAtGesture != userGestures) {
            val state = _ui.value
            val center = state.near?.lngLat
            val shown = state.categoryFiltered(state.categoryFilterBase(now()))
            if (shown.isNotEmpty()) _camera.trySend(CameraCommand.Fit(bboxOf(shown.take(12).map { it.lngLat } + listOfNotNull(center))))
        }
        // back from one connection: all of them in view again
        if (left == Panel.TRANSIT_TRIP || left == Panel.RENTALS) fitTransit()
        return true
    }

    private fun stopPreview() {
        roadTraces.clear()
        modeComparison = null
        routeJob?.cancel()
        optimizeJob?.cancel()
        transitPages.coroutineContext.cancelChildren()
        rentalJob?.cancel()
        modeTimesJob?.cancel()
        incidentsJob?.cancel()
        warningsJob?.cancel()
        evJob?.cancel()
        alongJob?.cancel()
    }

    fun home() {
        closeSearch()
        stopPreview()
        stopPlaceLoading()
        categoryJob?.cancel()
        reachJob?.cancel()
        hikesJob?.cancel()
        if (Panel.TIMELINE in _ui.value.stack) leaveTimeline()
        if (Panel.DRIVE in _ui.value.stack) leaveDrive()
        setSketch("reach", emptyList())
        setSketch("measure", emptyList())
        // everything of the panels goes; what the map is drawn from does not change with them
        _ui.update {
            UiState(
                sidePanel = it.sidePanel, following = it.following, offline = it.offline, canGoOnline = it.canGoOnline,
                offlineMap = it.offlineMap, offlineCovered = it.offlineCovered,
                offlineAvailable = it.offlineAvailable, offlineLoad = it.offlineLoad, liveView = it.liveView,
                trafficCountries = it.trafficCountries,
            )
        }
    }

    fun setCollapsed(collapsed: Boolean) = _ui.update { it.copy(collapsed = collapsed) }

    // ---- map view -------------------------------------------------------------------------

    private val _imagery = MutableStateFlow<ImageryNote?>(null)

    val unmeteredWifi = c.connectivity.unmeteredWifi
    private var groundColours = false

    fun setGroundColours(enabled: Boolean) {
        if (groundColours == enabled) return
        groundColours = enabled
        refreshImagery()
    }

    /** Whose aerial photos are in view, including the colours under the tilted map. */
    val imageryNote: StateFlow<ImageryNote?> = _imagery.asStateFlow()
    private var imageryJob: Job? = null

    /** Web: LayersPanel.tsx `ImageryCredit` (asked 300 ms after the map stopped). */
    private fun refreshImagery() {
        imageryJob?.cancel()
        val bounds = viewBounds
        // also while someone's live location is watched (ADR 0009): the aerial tiles of the view
        // come from the places service as well, so asking for their publishers tells it nothing new
        val ground = prefs.value.baseLayer == BaseLayer.MAP
        if ((ground && !groundColours) || _ui.value.offline || bounds == null) {
            _imagery.value = null
            return
        }
        val zoom = viewZoom
        val tilted = viewTilted
        imageryJob = viewModelScope.launch {
            imageryNotes(c.http, bounds, zoom, tilted, ground).collect {
                _imagery.value = it.takeUnless { ground && it.credits.isEmpty() }
            }
        }
    }

    fun onViewChanged(center: LngLat, zoom: Double, bounds: BBox, tilted: Boolean = false, overview: Boolean = false) {
        viewCenter = center
        viewZoom = zoom
        viewTilted = tilted
        // where a move of the user's ended: "Search this area" a few streets from where the list
        // searched (also while it loads; our own moves, fitting the results, don't count)
        // With no list yet, zoom buttons and "Show my location" can choose an area too.
        if (movedByUser || (_ui.value.panel == Panel.CATEGORY && categoryCenter == null)) {
            movedByUser = false
            val moved = movedAway(categoryCenter?.first, center, zoom)
            _ui.update { if (it.panel == Panel.CATEGORY && it.categoryMoved != moved) it.copy(categoryMoved = moved) else it }
        }
        refreshOffline()
        refreshOffer()
        viewBounds = bounds
        refreshImagery()
        // (not a place of the timeline's past or a recorded drive, nor a watched sharer's: where the app opens next
        // time, and goes to a new phone)
        // Keep the opening fit out of the saved views. On relaunch it still isn't a chosen area.
        if (!overview && _ui.value.panel !in PAST && _ui.value.liveView == null) c.settings.update { it.copy(camera = Triple(center.lon, center.lat, zoom)) }
        // Remember the user's view even offline, but never a sharer's: enabling traffic asks
        // about the last view right away.
        if (_ui.value.liveView == null) trafficFeed.onView(bounds, zoom)
    }

    /** A move of the user's began; where it ends (`onViewChanged`) decides "Search this area". */
    private var movedByUser = false

    /** Moves of the user's so far: one during a list's lookup keeps the map where they put it. */
    private var userGestures = 0

    /** The user moved the map by hand: stop keeping the position in the middle. */
    fun onMapMovedByUser() {
        movedByUser = nav.value == null
        userGestures += 1
        _ui.update {
            if (nav.value != null) it.copy(navCamera = NavCamera.FREE, liveView = it.liveView?.copy(following = false))
            else it.copy(following = false, liveView = it.liveView?.copy(following = false))
        }
    }

    fun toggleNavCamera() = _ui.update {
        it.copy(navCamera = if (it.navCamera == NavCamera.FOLLOW) NavCamera.OVERVIEW else NavCamera.FOLLOW)
    }

    /** "Show my location": centre on it and keep following until the map is moved. */
    fun locate() {
        if (!c.location.hasPermission) return
        if (!c.location.isEnabled) {
            _notices.trySend(Notice.LOCATION_OFF)
            return
        }
        _ui.update { it.copy(following = true) }
        // where the dot is (a fix that holds it still is not the middle of the map)
        val fix = shownFixes.replayCache.lastOrNull() ?: currentFix()
        if (fix != null) {
            _camera.trySend(CameraCommand.FlyTo(fix.lngLat, max(viewZoom, 15.0)))
        } else {
            viewModelScope.launch {
                val first = withTimeoutOrNull(10_000) { fixes.first() }
                if (first == null) {
                    _notices.trySend(Notice.NO_LOCATION)
                    _ui.update { it.copy(following = false) }
                } else if (_ui.value.following) {
                    _camera.trySend(CameraCommand.FlyTo(first.lngLat, max(viewZoom, 15.0)))
                }
            }
        }
    }

    /** Location access was refused for good: said, with the way to the app's settings. */
    fun onLocationRefused() {
        _notices.trySend(Notice.LOCATION_REFUSED)
    }

    fun onPermissionChanged() {
        c.navigation.onPermissionChanged()
        if (timelineWaitsForAccess && c.location.hasPrecisePermission) {
            timelineWaitsForAccess = false
            setTimeline(true)
        }
    }

    /** The timeline was switched on without location access: it starts once that is given. */
    private var timelineWaitsForAccess = false

    /** Switch the timeline on after the location dialog (the screen opens it). */
    fun timelineAfterAccess() {
        timelineWaitsForAccess = true
    }

    /**
     * The location dialog was answered (after `onPermissionChanged`): the timeline waits no
     * longer. Refused now and allowed later, for something else, it stays off.
     */
    fun onLocationAnswered() {
        timelineWaitsForAccess = false
    }

    init {
        // new positions (or deleted ones) while a day is on the screen: computed again, the map stays
        viewModelScope.launch {
            var seen = c.timeline.changes.value
            c.timeline.changes.collect { n ->
                if (n == seen) return@collect
                seen = n
                if (_ui.value.panel == Panel.TIMELINE && _ui.value.timeline?.day == java.time.LocalDate.now()) loadTimeline(fit = false)
            }
        }
    }

    fun resetNorth() {
        _camera.trySend(CameraCommand.ResetNorth)
    }

    fun zoomBy(delta: Double) {
        _camera.trySend(CameraCommand.ZoomBy(delta))
    }

    // ---- live traffic on the map --------------------------------------------------------------

    fun setShowTraffic(show: Boolean) = c.settings.update { it.copy(showTraffic = show) }
    fun setAlwaysShowScale(always: Boolean) = c.settings.update { it.copy(alwaysShowScale = always) }

    fun refreshRegion() {
        viewModelScope.launch { c.region.refresh() }
    }

    private fun syncTraffic() {
        trafficFeed.setEnabled(prefs.value.showTraffic && !c.offlineActive && _ui.value.liveView == null)
    }

    // ---- live location ------------------------------------------------------------------------

    /** The share this phone runs. */
    val liveShare = c.live.state
    private val _liveStart = MutableStateFlow(LiveStart.IDLE)
    val liveStart: StateFlow<LiveStart> = _liveStart.asStateFlow()

    /** Starts sharing the live location for `minutes` (asks for location access first if needed). */
    fun startLive(minutes: Int) {
        if (!c.location.hasPermission) {
            _liveStart.value = LiveStart.NO_LOCATION
            _locationRequests.trySend(Unit)
            return
        }
        _liveStart.value = LiveStart.STARTING
        viewModelScope.launch {
            _liveStart.value = try {
                c.live.start(minutes)
                LiveStart.IDLE
            } catch (e: CancellationException) {
                throw e
            } catch (_: NoLocationException) {
                LiveStart.NO_LOCATION
            } catch (_: Exception) {
                LiveStart.FAILED
            }
        }
    }

    fun stopLive() {
        _liveStart.value = LiveStart.IDLE
        c.live.stop()
    }

    fun dismissLiveEnded() = c.live.dismissEnded()

    /** A new share (a new link) as long as the one that ended. */
    fun shareLiveAgain() = startLive(c.live.lastMinutes)

    private var liveJob: Job? = null

    /** Where the map was before it went to the shared position: back there on closing. */
    private var beforeLive: CameraCommand? = null

    /**
     * Watches a shared live location (`<server>/?live=<id>#k=<key>`): its latest position,
     * decrypted here. Meanwhile the traffic overlay, which asks about the area in view, is off:
     * the view follows the sharer, and those requests would tell the server where they are.
     */
    fun watchLive(link: LiveLink?) {
        liveJob?.cancel()
        // a live link opens on the bare map, as the web does: the panels would cover the dot
        if (c.navigation.state.value == null && _ui.value.liveView == null) home()
        // a link that started the app comes before the map's first view: it opens (about) where
        // OwmScreen puts it, the saved camera or all the countries
        if (_ui.value.liveView == null) {
            beforeLive = prefs.value.camera?.let { (lon, lat, zoom) -> CameraCommand.JumpTo(LngLat(lon, lat), zoom) }
                ?: CameraCommand.Overview
        }
        _ui.update { it.copy(liveView = LiveViewUi(link, if (link == null) LiveViewStatus.OTHER_SERVER else LiveViewStatus.LOADING)) }
        syncTraffic()
        resumeLiveViewer()
    }

    /** Resume from the latest snapshot without changing the map's follow setting. */
    private fun resumeLiveViewer() {
        val view = _ui.value.liveView ?: return
        val link = view.link ?: return
        if (!started.value || (view.status != LiveViewStatus.LOADING && view.status != LiveViewStatus.LIVE)) return
        liveJob?.cancel()
        liveJob = viewModelScope.launch {
            var centred = view.position != null
            liveUpdates(c.http, link).collect { result ->
                _ui.update { s ->
                    val v = s.liveView ?: return@update s
                    s.copy(
                        liveView = when (result) {
                            is LiveViewResult.Position -> v.copy(status = LiveViewStatus.LIVE, position = result.position)
                            LiveViewResult.Ended -> v.copy(status = LiveViewStatus.ENDED)
                            LiveViewResult.Invalid -> v.copy(status = LiveViewStatus.INVALID)
                            LiveViewResult.Waiting, LiveViewResult.Failed -> v
                        },
                    )
                }
                if (result is LiveViewResult.Position) {
                    val at = LngLat(result.position.lon, result.position.lat)
                    // to it once, then along with it until the map is moved by hand
                    if (!centred) {
                        centred = true
                        _camera.trySend(CameraCommand.FlyTo(at, max(viewZoom, 15.0)))
                    } else if (_ui.value.liveView?.following == true) _camera.trySend(CameraCommand.FlyTo(at, null))
                }
            }
        }
    }

    /** Back to the shared position, following it again. */
    fun followLive() {
        val p = _ui.value.liveView?.position ?: return
        _ui.update { it.copy(liveView = it.liveView?.copy(following = true)) }
        _camera.trySend(CameraCommand.FlyTo(LngLat(p.lon, p.lat), null))
    }

    fun closeLive() {
        liveJob?.cancel()
        _ui.update { it.copy(liveView = null) }
        // leave the sharer's area before the overlays (traffic) ask about the view again, at once
        // as the web does: a flight could stop on the way (a touch), with the sharer still in view
        beforeLive?.let { _camera.trySend(it) }
        beforeLive = null
        syncTraffic()
    }

    fun openEvent(id: String) {
        val brief = events.value.firstOrNull { it.id == id } ?: return
        // navigating shows no panels: a card over the map then (web: the popup at the dot)
        val navigating = nav.value != null
        if (navigating) {
            _ui.update { it.copy(navEvent = brief, navEventLoad = Load.LOADING) }
        } else {
            _ui.update { it.copy(event = brief, eventLoad = Load.LOADING) }
            push(Panel.EVENT)
        }
        eventJob?.cancel()
        eventJob = viewModelScope.launch {
            val full = try {
                c.traffic.event(id)
            } catch (_: ApiException) {
                // ended meanwhile, or no connection
                null
            }
            ensureActive()
            val load = if (full != null) Load.DONE else Load.ERROR
            _ui.update {
                when {
                    navigating && it.navEvent?.id == id -> it.copy(navEvent = full ?: it.navEvent, navEventLoad = load)
                    !navigating && it.event?.id == id -> it.copy(event = full ?: it.event, eventLoad = load)
                    else -> it
                }
            }
        }
    }

    /** Closes the card of a closure tapped while navigating. */
    fun closeNavEvent() {
        if (_ui.value.navEvent == null) return
        eventJob?.cancel()
        _ui.update { it.copy(navEvent = null, navEventLoad = Load.IDLE) }
    }

    // ---- search -------------------------------------------------------------------------------

    internal val regionSuggestions = RegionSuggestions(viewModelScope, android.os.SystemClock::elapsedRealtime, c.offlineSearch::available) { key ->
        val ui = _ui.value
        ui.panel == Panel.SEARCH && ui.query == key.text && ui.searchLoad == Load.LOADING && ui.results.isEmpty() &&
            key.server == c.settings.serverUrl && key.language == c.strings.language
    }

    private suspend fun findSuggestions(request: SuggestionKey, byName: Boolean, find: suspend (Geocoder) -> Found): Found {
        suspend fun ask(geocoder: Geocoder) = c.computeForServer(request.server) { find(geocoder) }
        // A short plus code needs the right town to compute the pin. Wait for the full answer.
        val early = byName && !c.searchHttp.answersOnPhone() && _ui.value.results.isEmpty()
        return regionSuggestions.find(request, phone = if (early) ({ ask(c.phoneGeocoder) }) else null, normal = { ask(c.geocoder) })
    }

    private fun closeSearch() {
        searchJob?.cancel()
        // A new intent can ask for the same destination in a different mode.
        navigationSearchJob?.cancel()
        suggestions.cancel()
        regionSuggestions.clear()
        suggestions = phoneSuggestions()
    }

    private fun phoneSuggestions() = PhoneSuggestions(
        viewModelScope, android.os.SystemClock::elapsedRealtime,
        key = { query ->
            val (center, zoom) = searchBias(_ui.value.near)
            SuggestionKey(query, center, zoom, c.strings.language, c.settings.serverUrl)
        },
        online = { !c.offlineActive && !c.searchHttp.answersOnPhone() },
        preview = { request -> c.computeForServer(request.server) { c.geocoder.preview(request) } },
        loading = { places ->
            if (places.isNotEmpty()) regionSuggestions.clear()
            _ui.update { it.copy(results = places, resultsFromPhone = false, searchLoad = Load.LOADING) }
        },
    )

    /** `near`: a search around that place (from its card), not around where the map looks. */
    fun openSearch(target: SearchTarget = SearchTarget.EXPLORE, near: Place? = null, shared: Incoming.SharedDirections? = null) {
        closeSearch()
        _ui.update { it.copy(searchTarget = target, query = "", townQueries = emptySet(), results = emptyList(), searchLoad = Load.IDLE, near = near, sharedDirections = shared) }
        // the words of the kinds of place, before the first key
        viewModelScope.launch(Dispatchers.Default) { kindWords(c.strings.language) }
        push(Panel.SEARCH)
    }

    /**
     * Where a search or a category looks, and how closely: the place of `near`, else the user
     * while they are on the visible map, else the middle of the map (`searchPivot`).
     */
    private fun searchCenter(near: Place?, fallback: LngLat? = viewCenter): Pair<LngLat?, Double> {
        if (near != null) return near.lngLat to max(viewZoom, 14.0)
        val position = c.location.anyFix()?.takeIf { it.ageMs() <= PIVOT_POSITION_MAX_AGE_MS }?.lngLat
        return searchPivot(fallback, viewBounds, position) to viewZoom
    }

    /**
     * Watching someone's live location: the view is where they are, which the search isn't told
     * (web: `isViewingLive`, ADR 0009); the own position of any age, or no bias, instead. Null
     * while no share is watched.
     */
    private fun liveSearchBias(): Pair<LngLat?, Double>? =
        if (_ui.value.liveView != null) c.location.anyFix()?.lngLat to 12.0 else null

    /** Where a search looks around: `near`, else not a watched live share's position. */
    private fun searchBias(near: Place?): Pair<LngLat?, Double> =
        (if (near == null) liveSearchBias() else null) ?: searchCenter(near)

    fun onQueryChange(text: String) = search(text, submit = false)

    fun submitSearch() = search(_ui.value.query, submit = true)

    private fun search(text: String, submit: Boolean) {
        val query = text.take(200)
        _ui.update { it.copy(query = query) }
        regionSuggestions.typed(query)
        searchJob?.cancel()
        if (query.isBlank()) {
            suggestions.cancel()
            _ui.update { it.copy(results = emptyList(), searchLoad = Load.IDLE) }
            return
        }
        parseCoordinates(query)?.let { at ->
            val places = listOf(pin(at))
            suggestions.cancel(showing = places)
            _ui.update { it.copy(results = places, resultsFromPhone = false, searchLoad = Load.DONE) }
            return
        }
        // a plus code: a full one, or a short one without a town near where the search looks;
        // a short one with a town ("9V5P+X3 Amsterdam") is found near the town (web: PlaceInput)
        val plus = findPlusCode(query)
        val town = plus?.near?.takeIf { !plus.full && it.isNotEmpty() }
        if (plus != null && town == null) {
            // before the map has shown anything (a code shared to the app): where it opens
            val opens = prefs.value.camera?.let { (lon, lat) -> LngLat(lon, lat) }
            val spot = plusCodeSpot(plus.code, searchCenter(_ui.value.near).first ?: opens)
            val places = listOfNotNull(spot?.let { at -> plusCodePlace(plus.code, at) })
            suggestions.cancel(showing = places)
            _ui.update { it.copy(results = places, resultsFromPhone = false, searchLoad = Load.DONE) }
            return
        }
        suggestions.search(
            query, submit, allowPreview = plus == null,
            find = { request ->
                // "pizza near me" → places named pizza, "Ikea in der Nähe" → Ikea; one naming a place
                // ("Café am Markt", "pizza in Köln") as typed: it may be a name. A chain ("IKEA"): its
                // nearest stores first (the "all locations" list is the web's so far); a short plus
                // code's town is a place, not a chain
                val found = findSuggestions(request, byName = town == null) { geocoder ->
                    val parsed = parseQuery(query, kindWords(c.strings.language))
                    val text = town ?: if (parsed.intent?.location != null) query else parsed.searchText
                    c.ensureServer(request.server)
                    coroutineScope {
                        // "Köln Apotheke": Köln is the town and no place has that name (web: PlaceInput)
                        val place = parsed.guess?.location?.takeIf { town == null && _ui.value.searchTarget == SearchTarget.EXPLORE }?.let { location ->
                            async {
                                runCatching { geocoder.find(location, request.center, request.zoom, limit = 1).places.firstOrNull() }
                                    .getOrElse { if (it is CancellationException) throw it else null }
                            }
                        }
                        geocoder.find(text, request.center, request.zoom, brands = town == null).also { found ->
                            val isTown = place != null && isTownOf(place.await(), parsed.guess.location, query, found.places)
                            if (isTown) _ui.update { it.copy(townQueries = it.townQueries + query) }
                        }
                    }
                }
                if (plus == null || town == null) found else {
                    val places = listOfNotNull(firstSettlement(found.places)?.let { t -> plusCodeSpot(plus.code, t.lngLat)?.let { plusCodePlace(plus.code, it, t) } })
                    Found(places, found.fromPhone, complete = found.complete)
                }
            },
            done = { found ->
                regionSuggestions.clear()
                _ui.update { it.copy(results = found.places, resultsFromPhone = found.fromPhone, searchLoad = Load.DONE) }
            },
            failed = { e, places ->
                _ui.update { it.copy(results = places, searchLoad = Load.ERROR, tooManyRequests = e.tooManyRequests, searchNeedsRegion = searchNeedsRegion()) }
            },
        )
    }

    /** Search failed and no downloaded region can search: the way to one is Offline maps. */
    private fun searchNeedsRegion(): Boolean = !c.offlineSearch.hasIndex()

    /** A spot a plus code names; `town`: the place a short code was found from (web: PlaceInput's `plusCodePlace`). */
    private fun plusCodePlace(code: String, at: LngLat, town: Place? = null) = Place(
        id = "pin:%.6f,%.6f".format(Locale.ROOT, at.lon, at.lat),
        name = listOfNotNull(code, town?.name).joinToString(" "),
        lngLat = at,
        address = listOfNotNull(c.strings.plusCode, town?.name).joinToString(" · "),
        isPin = true,
    )

    private fun pin(at: LngLat, name: String? = null) = Place(
        id = "pin:%.6f,%.6f".format(Locale.ROOT, at.lon, at.lat),
        name = name ?: "%.5f, %.5f".format(Locale.ROOT, at.lat, at.lon),
        lngLat = at,
        // a spot another app named ("Kölner Dom") is shown under that name
        isPin = name == null,
    )

    /** A search result (or saved or recent place) was chosen. */
    fun choose(chosen: Place) {
        // (a recent or saved one may have been a stop: its times were that trip's)
        val place = chosen.copy(visit = null)
        val target = _ui.value.searchTarget.takeIf { _ui.value.panel == Panel.SEARCH } ?: SearchTarget.EXPLORE
        if (!place.isPin) c.recordRecent(place)
        if (target != SearchTarget.EXPLORE && chooseSharedStop(place)) return
        when (target) {
            SearchTarget.EXPLORE -> showPlace(place, replaceSearch = true)
            SearchTarget.FROM -> {
                back()
                _ui.update { it.copy(from = place) }
                loadRoutes()
            }
            SearchTarget.TO -> {
                back()
                _ui.update { it.copy(to = place) }
                loadRoutes()
            }
            SearchTarget.VIA -> {
                back()
                _ui.update {
                    val i = it.viaIndex
                    val via = if (i != null && i in it.via.indices) it.via.toMutableList().apply { set(i, place) } else it.via + place
                    it.copy(via = via.take(MAX_STOPS), viaIndex = null)
                }
                loadRoutes()
            }
        }
    }

    fun setDirectory(directory: VenueDirectory?) = _ui.update { it.copy(directory = directory) }

    /** Opens the place card and moves the map there. Only a directory result takes its parent along. */
    fun showPlace(
        place: Place,
        replaceSearch: Boolean = false,
        moveMap: Boolean = true,
        lookupAddress: Boolean = true,
        directory: VenueDirectory? = null,
    ) {
        if (replaceSearch) closeSearch()
        // another place: the Tours designed to the last one go
        if (_ui.value.tourDesign?.goal?.id != place.id) designTourTo(null)
        _ui.update {
            val stack = it.stack.filterNot { p -> p == Panel.PLACE || (replaceSearch && p == Panel.SEARCH) }
            it.copy(stack = stack + Panel.PLACE, place = place, directory = directory, collapsed = false, following = false, query = if (replaceSearch) "" else it.query,
                // (a place inside this one, from its whole card, has a whole one too; not one tapped on the map)
                placeDetails = moveMap && it.panel == Panel.PLACE && it.placeDetails)
        }
        if (moveMap) {
            val box = place.bounds
            _camera.trySend(if (box != null) CameraCommand.Fit(box) else CameraCommand.FlyTo(place.lngLat, max(viewZoom, 15.0)))
        } else if (!_ui.value.tripCard) {
            // tapped on the map: where it is stays, unless the opening sheet would cover it
            // (a small card moves the map itself, `uncover`)
            _camera.trySend(CameraCommand.Reveal(place.lngLat))
        }
        loadPlaceExtras(place)
        placeJob?.cancel()
        // imported from another app's file, which has no more than a name and a position: the place
        // of the index that it is, with its opening hours, takes the bookmark over
        if (isBareImport(place) && c.places.places.value.saved.any { it.place.id == place.id }) {
            resolveCard(place, updateSaved = true) { c.geocoder.indexed(place) ?: if (place.address == null) addressed(place) else null }
            return
        }
        // a POI tapped on the map or a pin: fill in what the search index knows about it
        if (lookupAddress && place.address == null && place.osmId == null && !place.id.startsWith("poi:")) {
            placeJob = viewModelScope.launch {
                val found = try {
                    c.computeForServer(c.settings.serverUrl) { addressed(place) }
                } catch (_: ApiException) {
                    null
                } ?: return@launch
                _ui.update { if (it.place?.id != place.id) it else it.copy(place = found) }
            }
        }
    }

    /** The place with the address of where it is. */
    private suspend fun addressed(place: Place): Place? {
        // The street at the centre of a Google Maps cell can be kilometres away.
        if (isApproximate(place)) return null
        val found = c.geocoder.reverse(place.lngLat) ?: return null
        // (a house's name is its street and number, which the address begins with)
        val name = found.name.takeIf { it != "?" && it != place.name && found.address?.contains(it) != true }
        return place.copy(address = listOfNotNull(name, found.address).joinToString(", "), country = place.country ?: found.country)
    }

    private var extrasJob: Job? = null

    private var reviewsJob: Job? = null
    private var placePoint: LngLat? = null
    private var weatherJob: Job? = null
    private var placeAirJob: Job? = null
    private var placeAirRefreshAt = 0L
    private var placeForecastAskedAt = 0L

    /** The window's layout changed (OwmScreen). */
    fun setSidePanel(beside: Boolean) = _ui.update { it.copy(sidePanel = beside) }

    /** From the small card beside a trip: the place's whole card, in the trip's place. */
    fun showPlaceDetails() = _ui.update { if (it.tripCard) it.copy(placeDetails = true) else it }

    private fun stopPlaceLoading() {
        placeJob?.cancel()
        extrasJob?.cancel()
        reviewsJob?.cancel()
        weatherJob?.cancel()
        placeAirJob?.cancel()
        placePoint = null
    }

    private data class CardReply(val media: PlaceMedia?, val partial: Boolean = false)

    // A resolved label can start this on the index worker before Main has opened
    // its card. If both answers arrive in the meantime, only show the full one.
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private fun CoroutineScope.placeMedia(place: Place, server: String): ReceiveChannel<CardReply> =
        produce(capacity = Channel.CONFLATED) {
            var first: PlaceMedia? = null
            val media = c.computeForServer(server) {
                // A search answered on the phone uses the region's Wikipedia text directly.
                if (c.offlineActive || c.searchHttp.answersOnPhone()) null
                else c.placeInfo.media(place, server) {
                    first = it
                    trySend(CardReply(it, partial = true))
                }
            }
            // When the follow-up and its retry fail, media() returns the partial answer
            // itself. That isn't a full answer, and the card already shows it.
            if (media == null || media !== first) send(CardReply(media))
        }

    // Both writers resume on Main. A reply can cancel even a slow SQLite read
    // without waiting for it, and that read can never replace a server answer.
    private suspend fun CoroutineScope.showCardMedia(
        place: Place, server: String, replies: ReceiveChannel<CardReply>, put: ((PlaceExtras) -> PlaceExtras) -> Unit,
    ) {
        val language = strings.language
        val canPreview = place.osmId != null && ("wikipedia" in place.tags || "wikidata" in place.tags) &&
            offlineRegions.value.any { it.searchReadable && it.contains(place.lngLat) }
        val preview = if (canPreview) launch {
            delay(DESCRIPTION_WAIT_MS)
            val (region, text) = withContext(Dispatchers.IO) { c.offlineSearch.preview(place, language) } ?: return@launch
            if (server != c.settings.serverUrl || language != strings.language) return@launch
            put { it.copy(downloaded = text) }
            // Deleting the region takes its text away. An update of it, or of another, doesn't.
            offlineRegions.first { all -> all.none { it.id == region.id } }
            put { it.copy(downloaded = null) }
        } else null
        replies.consumeEach { (media, partial) ->
            if (!isActive || server != c.settings.serverUrl) return@consumeEach
            val sameLanguage = language == strings.language
            if (media != null) {
                // Only a full answer says that there is no article. Until then (a first photo,
                // a source that didn't answer) the text someone may be reading stays.
                val open = sameLanguage && media.description == null && (partial || media.incomplete)
                if (!open) preview?.cancel()
                put { it.copy(onlineMedia = media, downloaded = it.downloaded.takeIf { open }) }
            } else if (!sameLanguage || _ui.value.placeExtras.downloaded == null) {
                // Offline, a phone search or a failed request: allow the usual wider
                // lookup and another language if there's no text in the UI language.
                preview?.cancel()
                val text = withContext(Dispatchers.IO) {
                    runCatching { c.offlineSearch.description(place, strings.language) }.getOrNull()
                }
                if (server == c.settings.serverUrl) put { it.copy(downloaded = text) }
            }
        }
    }

    /**
     * Photos, a description and the weather of a place card, each when it arrives. When a
     * label resolves, keep answers and in-flight requests whose coordinates still match.
     * Forecasts and warnings share a precision, air quality uses a finer one.
     */
    private fun loadPlaceExtras(place: Place, resolvedFrom: Place? = null, pendingMedia: ReceiveChannel<CardReply>? = null) {
        val previous = _ui.value.placeExtras
        val server = c.settings.serverUrl
        // Label ids round to five decimals. Two taps with the same id can
        // still be on opposite sides of a four-decimal forecast boundary.
        val sameId = previous.id == place.id
        if (sameId && server == previous.server && placePoint == place.lngLat) {
            pendingMedia?.cancel()
            return
        }
        extrasJob?.cancel()
        reviewsJob?.cancel()
        val from = placePoint?.takeIf { server == previous.server && (sameId || previous.id == resolvedFrom?.id) }
        placePoint = place.lngLat
        val sameWeather = from != null && c.placeInfo.sameWeatherPoint(from, place.lngLat)
        val sameAir = from != null && c.placeInfo.sameAirPoint(from, place.lngLat)
        if (!sameWeather) {
            weatherJob?.cancel()
            placeForecastAskedAt = now()
        }
        if (!sameAir) {
            placeAirJob?.cancel()
            placeAirRefreshAt = 0L
        }
        val extras = PlaceExtras(
            id = place.id, server = server, forecast = if (sameWeather) previous.forecast else null,
            inside = _ui.value.directory?.takeIf { it.venue.id == place.id }?.inside,
            warnings = if (sameWeather) previous.warnings else null,
            air = if (sameAir) previous.air else null,
        )
        _ui.update { it.copy(placeExtras = extras) }
        // (nothing about the parked car's spot is asked of the server)
        if (place.isMyLocation || place.id == PARKED_ID) return
        fun put(change: (PlaceExtras) -> PlaceExtras) = _ui.update {
            if (it.placeExtras.id == place.id) it.copy(placeExtras = change(it.placeExtras)) else it
        }
        // A retained request can finish after the label's id and exact coordinates changed.
        // A different request or a closed card cancels its job on this same UI thread.
        fun CoroutineScope.atSpot(change: (PlaceExtras) -> PlaceExtras) {
            if (isActive && server == c.settings.serverUrl) _ui.update { it.copy(placeExtras = change(it.placeExtras)) }
        }
        if (!sameWeather) weatherJob = viewModelScope.launch {
            launch {
                c.computeForServer(server) { c.placeInfo.forecast(place.lngLat) }?.let { f -> atSpot { it.copy(forecast = f) } }
            }
            launch {
                watchWarnings(Panel.PLACE, server, { listOf(place.lngLat) }) { found ->
                    atSpot { it.copy(warnings = found) }
                }
            }
        }
        if (!sameAir && !c.offlineActive) loadPlaceAir(place.lngLat, server)
        if (reviewable(place) && !c.offlineActive) loadReviews(place, server)
        extrasJob = viewModelScope.launch {
            // a dropped pin has no photos of its own (nearby ones would be of something else)
            if (!place.isPin) {
                launch {
                    // a tapped label: its tags follow in a moment, and with them another request.
                    // The first one would cost the service a search that is thrown away (web:
                    // PlaceMedia.tsx); this job is cancelled when they come
                    if (place.tags.isEmpty() && (place.id.startsWith("poi:") || place.id.startsWith("label:"))) delay(PROVISIONAL_WAIT_MS)
                    showCardMedia(place, server, pendingMedia ?: placeMedia(place, server), ::put)
                }
            }
            // (the phone's offline index has no venue outlines)
            if (extras.inside == null && isVenue(place) && !c.offlineActive) {
                launch { c.computeForServer(server) { runCatching { c.geocoder.inside(place) }.getOrNull() }?.let { i -> put { it.copy(inside = i) } } }
            }
        }
        // Also cancel a request started on the index worker if this card closes
        // before the UI coroutine has had a chance to start consuming it.
        if (pendingMedia != null) extrasJob?.invokeOnCompletion { pendingMedia.cancel() }
    }

    /** Like the first request, a refresh belongs to the spot even if its label resolves. */
    private fun loadPlaceAir(point: LngLat, server: String) {
        placeAirRefreshAt = now() + AIR_REFRESH_MS
        placeAirJob = viewModelScope.launch {
            val reply = c.computeForServer(server) { c.placeInfo.air(point) } ?: return@launch
            val air = reply.air?.takeIf { it.expiresAt > now() }
            _ui.update { it.copy(placeExtras = it.placeExtras.copy(air = air)) }
        }
    }

    /** While the card is visible, expire readings even offline or during a slow refresh. */
    suspend fun followPlaceAir(place: Place, server: String) = coroutineScope {
        if (place.isMyLocation || place.id == PARKED_ID) return@coroutineScope
        launch {
            ui.map { it.placeExtras.air }.distinctUntilChanged().collectLatest { air ->
                if (air == null) return@collectLatest
                delay(air.expiresAt - now())
                _ui.update { if (it.placeExtras.air == air) it.copy(placeExtras = it.placeExtras.copy(air = null)) else it }
            }
        }
        c.offlineActiveChanges.collectLatest { offline ->
            if (offline) return@collectLatest
            while (true) {
                delay(placeAirRefreshAt - now())
                if (placePoint != place.lngLat || _ui.value.placeExtras.id != place.id || server != c.settings.serverUrl) return@collectLatest
                placeAirJob?.cancel()
                loadPlaceAir(place.lngLat, server)
            }
        }
    }

    /** The first request belongs to the spot. Only a visible place panel keeps asking (max-age=900). */
    suspend fun followPlaceForecast(place: Place, server: String) {
        if (place.isMyLocation || place.id == PARKED_ID) return
        while (true) {
            delay((placeForecastAskedAt + 15 * 60_000L - now()).coerceAtLeast(0))
            val fresh = if (c.offlineActive) null else c.computeForServer(server) { c.placeInfo.forecast(place.lngLat) }
            if (placePoint != place.lngLat || _ui.value.placeExtras.id != place.id) return
            placeForecastAskedAt = now()
            // On failure the card can still use the remaining hours of the last answer.
            if (fresh != null) _ui.update { it.copy(placeExtras = it.placeExtras.copy(forecast = fresh)) }
        }
    }

    /** Asks for the open reviews of the open card. An earlier question's answer no longer counts. */
    private fun loadReviews(place: Place, server: String) {
        reviewsJob?.cancel()
        reviewsJob = viewModelScope.launch {
            val reviews = c.computeForServer(server) { c.placeInfo.reviews(place) } ?: return@launch
            _ui.update { if (it.placeExtras.id == place.id) it.copy(placeExtras = it.placeExtras.copy(reviews = reviews)) else it }
        }
    }

    private val _indoorLevel = Channel<String>(capacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** A floor to show in the indoor maps' level picker, asked for from a card. */
    val indoorLevelRequests: Flow<String> = _indoorLevel.receiveAsFlow()

    /**
     * The indoor map of a venue at one floor ("At this place" → floor plan): the middle of the
     * floor's places, or its most important place when they are too far apart for the zoom
     * (terminals, campuses). Web: AtThisPlace `showFloor`, which fits the zoom to the places
     * within 17..19; here a fixed 17.5, which shows about 500 m.
     */
    fun showIndoorFloor(level: String, places: List<Place>) {
        val first = places.firstOrNull() ?: return
        val layers = prefs.value.layers
        if (!layers.indoor) setMapLayers(layers.copy(indoor = true))
        _indoorLevel.trySend(level)
        val box = bboxOf(places.map { it.lngLat })
        val centre = if (distanceM(LngLat(box.west, box.south), LngLat(box.east, box.north)) > 500) first.lngLat
            else LngLat((box.west + box.east) / 2, (box.south + box.north) / 2)
        _camera.trySend(CameraCommand.FlyTo(centre, INDOOR_FLOOR_ZOOM))
    }

    // ---- what a route is made of (web: RoadBreakdown.tsx, lez/RouteZones.tsx) -----------------

    private data class RoadTrace(
        val line: IdentityKey<List<LngLat>>,
        val stops: List<Int>,
        val costing: String,
        val hikeDifficulty: Int?,
        val server: String,
    )

    private class Traced(val answer: Deferred<RoadBreakdown?>) {
        var readers = 0
    }

    // Only the choices of this preview. Late labels and travel times keep the same geometry.
    private val roadTraces = mutableMapOf<RoadTrace, Traced>()

    /** Road types, surfaces, hiking grades, heights and traffic lights of a route. */
    suspend fun roadBreakdown(route: Route, server: String, hikeDifficulty: Int? = null): RoadBreakdown? {
        val preview = _ui.value
        if (preview.routeLoad != RouteLoad.READY || preview.routeServer != server || preview.route?.shape !== route.shape) return null
        c.ensureServer(server)
        val key = RoadTrace(IdentityKey(route.shape), stopShapeIndices(route.maneuvers), route.costing, hikeDifficulty, server)
        val trace = roadTraces.getOrPut(key) {
            Traced(viewModelScope.async { traceRoads(route, server, hikeDifficulty) })
        }
        // The chart shares its request with the EV plan or bike warning. Cancel when both leave.
        trace.readers++
        var result: RoadBreakdown? = null
        try {
            result = trace.answer.await()
            return result
        } finally {
            trace.readers--
            if (trace.readers == 0 && result?.roads?.any { it.meters > 0 } != true) {
                roadTraces.remove(key, trace)
                trace.answer.cancel()
            }
        }
    }

    private suspend fun traceRoads(route: Route, server: String, hikeDifficulty: Int? = null): RoadBreakdown? {
        if (c.offlineActive && route.bikeTrace == null) return null
        return try {
            c.computeForServer(server) { c.router.roadBreakdown(route, hikeDifficulty) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private data class ZoneCheck(
        val line: IdentityKey<List<LngLat>>,
        val turns: IdentityKey<List<Maneuver>>,
        val vehicle: Vehicle,
        val day: String,
        val server: String,
    )

    /** The panel and its pinned footer share one check of the selected route. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val routeZones: StateFlow<List<LezZone>> by lazy {
        combine(ui, screenPrefs) { s, settings ->
            val route = s.route
            if (route?.mode != TravelMode.CAR || s.offline) null
            else ZoneCheck(
                IdentityKey(route.shape), IdentityKey(route.maneuvers), (s.linkOptions ?: settings.routing).vehicle,
                java.time.LocalDate.now().toString(), settings.serverUrl,
            )
        }.distinctUntilChanged().transformLatest { check ->
            emit(emptyList<LezZone>())
            if (check != null && !c.offlineActive) {
                emit(withContext(c.compute) {
                    zonesOnRoute(check.line.value, c.lez.all(), check.vehicle, check.day, check.turns.value)
                })
            }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(replayExpirationMillis = 0), emptyList())
    }

    // ---- reviews and notes (web: PlaceReviews, ReportDialog) ----------------------------------

    /** The name last shown with a review. */
    var reviewNickname: String
        get() = c.reviewKeys.nickname
        set(value) {
            c.reviewKeys.nickname = value
        }

    /**
     * Signs a review on the phone and publishes it; the reviews are asked for again after.
     * `visited`: rated at the end of a trip there (a first-hand visit).
     */
    suspend fun publishReview(place: Place, stars: Int?, opinion: String, nickname: String, visited: Boolean = false): Boolean {
        val jwt = try {
            withContext(Dispatchers.Default) {
                signReview(
                    ReviewDraft(reviewName(place), place.lngLat, stars, opinion, nickname, osmRef(place), visited),
                    c.reviewKeys.key(),
                    prefs.value.serverUrl,
                    System.currentTimeMillis(),
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // (a keystore that won't make or use the key)
            android.util.Log.w("OpenWebMap", "review not signed", e)
            return false
        }
        return publishReview(place, jwt, R.string.reviewThanks)
    }

    /**
     * A signed review, edit or deletion: published, then the card says so (`done`) and asks for the
     * place's reviews again. The old list goes at once: it would contradict the message.
     */
    private suspend fun publishReview(place: Place, jwt: String, done: Int): Boolean {
        if (!c.placeInfo.publishReview(jwt)) return false
        osmRef(place)?.let { c.reviewKeys.rememberRated(it) }
        c.placeInfo.forgetSummary(place)
        val extras = _ui.value.placeExtras
        if (extras.id == place.id) {
            _ui.update { it.copy(placeExtras = it.placeExtras.copy(reviews = null, reviewDone = done)) }
            loadReviews(place, extras.server)
        }
        return true
    }

    /** The keys of this phone: reviews signed with them can be edited and deleted here. */
    suspend fun ownReviewKeys(): OwnKeys = withContext(Dispatchers.IO) { c.reviewKeys.own() }

    /** A review as it was signed, for the form; null without an answer. */
    suspend fun reviewOriginal(id: String): ReviewOriginal? = c.placeInfo.reviewOriginal(id)

    /** Publishes the edit of a review of this phone. */
    suspend fun editReview(place: Place, edit: ReviewEdit, change: ReviewChange): EditResult {
        val jwt = signedWith(edit.review) { key -> signEdit(edit.review.id, edit.original, change, key, prefs.value.serverUrl, System.currentTimeMillis()) }
            .getOrElse { return EditResult.FAILED } ?: return EditResult.UNCHANGED
        return if (publishReview(place, jwt, R.string.reviewChanged)) EditResult.PUBLISHED else EditResult.FAILED
    }

    suspend fun deleteReview(place: Place, review: OwnReview): Boolean {
        val jwt = signedWith(review) { key -> signDeletion(review.id, key, prefs.value.serverUrl, System.currentTimeMillis()) }.getOrElse { return false }
        return publishReview(place, jwt, R.string.reviewDeleted)
    }

    private suspend fun <T> signedWith(review: OwnReview, sign: (ReviewKey) -> T): Result<T> = withContext(Dispatchers.IO) {
        runCatching { sign(checkNotNull(c.reviewKeys.keyFor(review.kid)) { "no key for this review" }) }
            .onFailure { android.util.Log.w("OpenWebMap", "change of a review not signed", it) }
    }

    /** This phone's keys as a file; null without one that can be saved. */
    suspend fun reviewKeyBackup(): String? = withContext(Dispatchers.IO) { c.reviewKeys.backup() }

    /** Adds the keys of such a file; what to say about it (a string resource). */
    suspend fun restoreReviewKeys(text: String): Int = withContext(Dispatchers.IO) {
        val keys = parseReviewKeys(text)
        when {
            keys.isEmpty() -> R.string.reviewKeyInvalid
            c.reviewKeys.add(keys) -> R.string.reviewKeyRestored
            else -> R.string.reviewKeyNotKept
        }
    }

    /** "How was it?" at the end of a trip to `place` (web: ArrivalRating)? */
    fun askAfterArrival(place: Place): Boolean =
        org.openwebmap.app.core.api.askAfterArrival(place, c.reviewKeys.promptOff, c.reviewKeys.rated)

    /** No more "How was it?" after trips. */
    fun turnReviewPromptOff() {
        c.reviewKeys.promptOff = true
    }

    /** "Wrong data" at a gas station with MTS-K prices (web: FuelComplaintDialog). */
    suspend fun reportFuel(station: String, type: String, price: Double?, text: String?): ComplaintResult = c.fuel.complain(station, type, price, text)

    /** "Report a problem" at a spot: an anonymous OpenStreetMap note (ADR 0006). */
    suspend fun reportProblem(at: LngLat, name: String?, text: String, overture: String? = null): NoteResult =
        c.placeInfo.reportProblem(at, noteText(name, text, overture))

    // ---- "Add a missing place" (web: ui/AddPlacePanel.tsx) --------------------------------------

    private var addPlaceForms = 0

    /**
     * The form, its pin at `at`, and the map close enough to put it on an entrance; `name`: what
     * was searched for. `placed` false: `at` is only where the map looks (from a search), the
     * map stays where it is and the user taps the place first.
     */
    fun openAddPlace(at: LngLat, name: String = "", placed: Boolean = true) {
        _ui.update { it.copy(addPlace = AddPlaceUi(at, name.trim(), placed = placed, form = ++addPlaceForms)) }
        push(Panel.ADD_PLACE)
        if (placed) _camera.trySend(CameraCommand.FlyTo(at, max(viewZoom, 17.0)))
    }

    /** From a search that didn't find it: the pin where the map looks (else the phone's position). */
    fun addMissingPlace(name: String) {
        val at = viewCenter ?: currentFix()?.lngLat ?: return
        openAddPlace(at, name, placed = false)
    }

    /** What is typed or chosen in the form. */
    fun editAddPlace(change: (AddPlaceUi) -> AddPlaceUi) = _ui.update { s -> s.addPlace?.let { s.copy(addPlace = change(it)) } ?: s }

    fun moveAddPlace(at: LngLat) = editAddPlace { if (it.sent != null || it.sending) it else it.copy(at = at, placed = true) }

    /** The missing place as an anonymous OpenStreetMap note at its pin (ADR 0006). */
    fun sendMissingPlace(text: String) {
        val form = _ui.value.addPlace?.takeIf { it.placed && !it.sending && it.sent == null } ?: return
        editAddPlace { it.copy(sending = true, result = null) }
        viewModelScope.launch {
            val result = c.placeInfo.reportProblem(form.at, text)
            editAddPlace { if (it.form == form.form) it.copy(sending = false, result = result, at = form.at) else it }
        }
    }

    /**
     * A reported place among the saved ones, with the note's link: a reminder on this phone (a
     * pin saved there before gets the link after its own note). False when there is no room.
     */
    fun saveReported(place: Place, note: String): Boolean = changeSaved { saved ->
        withSaved(saved, place)?.map {
            when {
                it.place.id != place.id || it.note?.contains(note) == true -> it
                it.note.isNullOrBlank() -> it.copy(note = note)
                else -> it.copy(note = "${it.note}\n$note".take(org.openwebmap.app.core.model.MAX_NOTE))
            }
        }
    }

    /** The link to a place's menu that the map doesn't have yet, as a note for its mappers. */
    suspend fun reportMenu(place: Place, link: String, label: String): NoteResult =
        c.placeInfo.reportProblem(place.lngLat, menuNoteText(place.name, place.osmType, place.osmId, link, label))

    /** A stop's board; null: no answer. */
    suspend fun board(place: Place, server: String, query: BoardQuery): BoardAnswer? = try {
        c.computeForServer(server) { c.transit.board(place, query) }
    } catch (_: TransitException) {
        null
    }

    suspend fun tripStops(departure: Departure, server: String): TripStops? = try {
        c.computeForServer(server) { c.transit.trip(departure) }
    } catch (_: TransitException) {
        null
    }

    /**
     * Keeps the open connection up to date while its panel is on the screen: about one small
     * request a minute for each ride still to come (web: LiveTrip.tsx `useLiveTrips`).
     */
    suspend fun followTrip(found: TransitItinerary) {
        while (true) {
            val server = _ui.value.routeServer ?: return
            val known = _ui.value.transitSearch?.live(found) ?: return
            if (runsToAsk(known.trip, now(), known.at).isEmpty()) return
            delay((known.askedAt + refreshMs(known.trip, now()) - now()).coerceAtLeast(0))
            val live = c.computeForServer(server) { c.transit.refresh(known, now()) }
            _ui.update {
                // (a new search meanwhile has its own)
                val search = it.transitSearch?.takeIf { s -> s.live(found).trip === known.trip } ?: return@update it
                it.copy(transitSearch = search.copy(live = search.live + (found.id to live)))
            }
        }
    }

    /** Lets [followTrip] ask at once when it starts again. */
    fun retryTrip(found: TransitItinerary) = _ui.update {
        val search = it.transitSearch ?: return@update it
        it.copy(transitSearch = search.copy(live = search.live + (found.id to search.live(found).copy(askedAt = 0))))
    }

    /** The time of day (see `AppContainer.clock`). */
    fun now(): Long = c.clock()

    /** One clock for visible opening hours and trips leaving now. A new foreground subscription reads it immediately. */
    val clockMinutes by lazy {
        kotlinx.coroutines.flow.flow {
            while (true) {
                val at = now()
                val elapsed = at % 60_000
                emit(at - elapsed)
                delay(60_000 - elapsed)
            }
        }.shareIn(viewModelScope, SharingStarted.WhileSubscribed(replayExpirationMillis = 0), replay = 1)
    }

    /** A photo of a place card; null if it can't be had. */
    suspend fun photo(path: String, maxPx: Int, server: String) = c.images.load(path, maxPx, server)

    /** Rows' pictures and lines of the session, by what was asked (a filter or another list doesn't ask again). */
    private val rowMediaCache = object : LinkedHashMap<String, RowMedia>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, RowMedia>?) = size > 300
    }

    /**
     * A nearby list row's thumbnail and one line (web: CategoryPanel.tsx `useRowMedia`); null
     * offline, without an answer or with nothing to show. An answer is kept, an empty one too
     * (a chip toggled doesn't ask again); a failed request is asked again next time. Main thread.
     */
    suspend fun rowMedia(place: Place, server: String): RowMedia? {
        if (server != c.settings.serverUrl || c.offlineActive || c.searchHttp.answersOnPhone()) return null
        // A paused list can outlive a change of server. Its cache key, request and
        // signed thumbnail must all belong to the server that supplied the row.
        val key = mediaQuery(place.tags).joinToString("|") { "${it.first}=${it.second}" } + "|" + strings.language + "|" + server
        val media = rowMediaCache[key] ?: c.computeForServer(server) { c.placeInfo.rowMedia(place.tags, server) }
            ?.also { if (!it.incomplete) rowMediaCache[key] = it } ?: return null
        return media.takeUnless { it.isEmpty }
    }

    fun onMapLongPress(at: LngLat) {
        if (nav.value != null) return
        if (_ui.value.measure != null) return measureAdd(at)
        if (_ui.value.panel == Panel.ADD_PLACE) return moveAddPlace(at)
        if (_ui.value.movesCar) return moveParked(at)
        showPlace(pin(at), moveMap = false)
    }

    /**
     * A spot of the map without a label was tapped: a pin there and what is there (its address
     * arrives a moment later), as in the web app. Not zoomed out to a country (a pin "here" is
     * a random field). A route being planned stays under the card.
     */
    fun onMapTapped(at: LngLat) {
        if (_ui.value.measure != null) return measureAdd(at)
        if (_ui.value.panel == Panel.ADD_PLACE) return moveAddPlace(at)
        if (nav.value != null) return
        // (zoomed out: the weather warnings there, when their layer is on)
        if (viewZoom < 9.0) return warnings.tap(at)
        val place = pin(at)
        showPlace(place, moveMap = false)
        warnings.tap(at, pinId = place.id)
    }

    /** A town's name on the map: that town (searched by its name there), not a pin next to it. */
    fun onLabelTapped(name: String, at: LngLat) {
        if (nav.value != null) return
        val shown = Place(id = "label:%.5f,%.5f".format(Locale.ROOT, at.lon, at.lat), name = name, lngLat = at)
        // The name lookup below replaces the usual reverse lookup for this tap only.
        showPlace(shown, moveMap = false, lookupAddress = false)
        resolveCard(shown, updateSaved = false) {
            c.geocoder.searchPlaces(name, at, 10.0, 3).firstOrNull { distanceM(it.lngLat, at) < 20_000 }
        }
    }

    /** A saved place on the map: that one, with what the user wrote on it. */
    fun onSavedTapped(id: String) {
        if (nav.value != null) return
        val mine = places.value.saved.firstOrNull { it.place.id == id }?.place ?: return
        // saved as a bare label of the map (offline): still asked of the index, to become the place it is
        if (id.startsWith("poi:")) return onPoiTapped(mine.name, mine.lngLat, mine.category?.substringAfter('='), mine.tags[OVERTURE_SOURCE])
        placeJob?.cancel()
        showPlace(mine, moveMap = false)
    }

    /** A named place of the basemap was tapped: its entry in the search index, if it has one. */
    fun onPoiTapped(name: String, at: LngLat, kind: String? = null, overture: String? = null) {
        if (nav.value != null) return
        // what the basemap says it is, as the web app labels it: a station the search index
        // doesn't have still gets a station's card
        val shown = Place(
            id = "poi:%.6f,%.6f".format(Locale.ROOT, at.lon, at.lat), name = name, lngLat = at,
            category = kind?.let { "amenity=$it" },
            // a place from Overture Maps (the extra POI layer): its source, for the card's credit
            tags = overture?.let { mapOf(OVERTURE_SOURCE to it) }.orEmpty(),
        )
        // saved already: that one at once (its star filled), also offline. Saved as a bare
        // label of the map (offline): still asked of the index, to become the place it is
        val known = savedTapped(name, shown, c.places.places.value.saved.map { it.place })
        if (known != null && !known.id.startsWith("poi:")) {
            placeJob?.cancel()
            showPlace(known, moveMap = false)
            return
        }
        val card = known ?: shown
        showPlace(card, moveMap = false)
        resolveCard(card, updateSaved = true) {
            // A route area only finds this same label of the map again, without its kind (nor an
            // OSM id or address): the card and its bookmark stay as they are.
            val found = c.geocoder.searchPlaces(name, at, 17.0, 5).filter { it.osmId != null || it.address != null }
            // A nearby café is not the station that was tapped.
            resolveTapped(name, shown, found)
        }
    }

    /**
     * The map and sheet can occupy the UI thread when a name lookup finishes. Start
     * asking for the matching photos and description on the worker straight away.
     * The card itself never has to wait for them.
     */
    private fun resolveCard(card: Place, updateSaved: Boolean, find: suspend () -> Place?) {
        placeJob?.cancel()
        val server = c.settings.serverUrl
        viewModelScope.launch {
            placeJob = coroutineContext.job
            c.computeForServer(server) {
                val match = try {
                    find()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                } ?: return@computeForServer
                c.ensureServer(server)
                if (_ui.value.place?.id != card.id) return@computeForServer
                val media = if (match.isPin || match.isMyLocation) null else placeMedia(match, server)
                withContext(Dispatchers.Main.immediate) {
                    if (server != c.settings.serverUrl || _ui.value.place?.id != card.id) {
                        media?.cancel()
                        return@withContext
                    }
                    // The extras job now owns cancellation, including when the same
                    // resolved card is opened again while its photos are in flight.
                    placeJob = null
                    // Saved while the index was asked: the bookmark follows the card.
                    if (updateSaved) c.places.update { it.copy(saved = withResolved(it.saved, card.id, match)) }
                    _ui.update { it.copy(place = match) }
                    loadPlaceExtras(match, card, media)
                }
            }
        }
    }

    /** `near`: around that place (from its card or a search around it), not around the view. */
    fun openCategory(
        category: ListedKind,
        near: Place? = null,
        ask: NearbyAsk? = null,
        also: List<ListedKind> = emptyList(),
        /** The search said "nearest" ("nächste Apotheke"): nearest first, not notable first. */
        nearest: Boolean = false,
    ) {
        // watching someone's live location: the view is where they are, which the search isn't
        // told (web: CategoryPanel's `isViewingLive`); around the own position, however old, or
        // no list
        val watching = _ui.value.liveView != null && near == null
        // A recent position still counts on the opening map. Its arbitrary middle doesn't.
        val fallback = if (prefs.value.camera == null && viewZoom < AREA_MIN_ZOOM) null else viewCenter
        val (center, zoom) = if (watching) c.location.anyFix()?.lngLat to viewZoom else searchCenter(near, fallback)
        if (watching && center == null) {
            _notices.trySend(Notice.NO_LOCATION)
            return
        }
        categoryJob?.cancel()
        categoryCenter = center?.let { it to zoom }
        areaFrom = null
        val categories = (listOf(category) + also).distinct()
        _ui.update {
            it.copy(
                categories = categories, categoryPlaces = emptyList(), categoryAt = null, near = near,
                categoryLoad = if (center == null) Load.IDLE else Load.LOADING,
                categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(), categoryMoved = false, nearbyFilters = emptySet(), nearestFirst = nearest,
                nearbyAsk = ask, nearbyHours = when {
                    ask == null -> it.nearbyHours
                    Filter.OPEN in ask.filters -> NearbyHours.Now
                    else -> null
                },
            )
        }
        push(Panel.CATEGORY)
        if (center != null) loadCategory(categories, near, center, zoom, fit = true)
    }

    /**
     * A search understood as a nearby list ("pizza near me", "Apotheke in Köln geöffnet"; web:
     * PlaceInput's intent option): around the place it named, the user for "near me", else as
     * a category word is.
     */
    fun openIntent(intent: QueryIntent, title: String) {
        val category = intent.categories.firstOrNull() ?: return
        val ask = NearbyAsk(intent.cuisine, title, intent.filters, intent.notes)
            .takeIf { intent.cuisine != null || intent.filters.isNotEmpty() || intent.notes.isNotEmpty() }
        val near = _ui.value.near
        val location = intent.location
        if (location == null) {
            val here = if (intent.nearMe) recentLocationPlace() else null
            openCategory(category, here ?: near, ask, intent.categories.drop(1), intent.nearest)
            return
        }
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            val (center, zoom) = searchBias(near)
            val place = runCatching { c.geocoder.find(location, center, zoom, limit = 1).places.firstOrNull() }
                .getOrElse { if (it is CancellationException) throw it else null }
            // ("pizza in Kölm": said, not a tap that does nothing)
            if (place != null) openCategory(category, place, ask, intent.categories.drop(1), intent.nearest)
            else _notices.trySend(Notice.PLACE_NOT_FOUND)
        }
    }

    /** One of the search's filters (or its cuisine) on or off: the list asked again. */
    fun toggleAsk(filter: Filter?) {
        val ask = _ui.value.nearbyAsk ?: return
        val next = if (filter == null) ask.copy(cuisineOn = !ask.cuisineOn)
        else ask.copy(off = if (filter in ask.off) ask.off - filter else ask.off + filter)
        _ui.update { it.copy(nearbyAsk = next) }
        retryCategory()
    }

    /** Where the list looks (kept for adding or removing a category: the same spot). */
    private var categoryCenter: Pair<LngLat, Double>? = null

    /** A card opened from the first rows can use the area response once it arrives. */
    private class CategoryFeed(val places: List<Place>, val fitAtGesture: Int?, val job: Job)
    private var pendingFeed: CategoryFeed? = null

    /**
     * The place a list was about before "Search this area", and its categories: Back returns to
     * that list. (A second search of the area keeps it: Back skips the areas in between, where
     * the web app has a history entry for each.)
     */
    private var areaFrom: Pair<Place, List<ListedKind>>? = null

    /** A search answered entirely on the phone still describes this area after a server change. */
    private fun UiState.withoutServerList(): UiState {
        if (Panel.CATEGORY !in stack || categoryLoad == Load.IDLE || categories.isEmpty() || (categoryLoad == Load.DONE && categoryFromPhone)) return this
        return copy(
            categoryLoad = Load.ERROR, categoryPlaces = emptyList(), categoryFromPhone = false,
            categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(),
            categoryAt = null, searchNeedsRegion = false,
        )
    }

    /** Adds a category to the list or takes it out (web: `toggleCategory`); none: "choose one". */
    fun toggleCategory(category: ListedKind) {
        val s = _ui.value
        val (center, zoom) = categoryCenter ?: return
        val categories = if (category in s.categories) s.categories - category else s.categories + category
        _ui.update {
            it.copy(
                categories = categories, categoryPlaces = emptyList(), categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(),
                categoryLoad = if (categories.isEmpty()) Load.DONE else Load.LOADING,
                chargerFilters = if (Category.CHARGING in categories) it.chargerFilters else emptySet(),
                // the chips are made from the categories' places: other categories, other chips
                nearbyFilters = emptySet(),
            )
        }
        categoryJob?.cancel()
        if (categories.isNotEmpty()) loadCategory(categories, s.near, center, zoom, fit = true)
    }

    /** Repeat the search at the same centre and zoom with the current filters. */
    fun retryCategory() {
        val s = _ui.value
        val (center, zoom) = categoryCenter ?: return
        if (s.categories.isEmpty()) return
        _ui.update { it.copy(categoryLoad = Load.LOADING) }
        loadCategory(s.categories, s.near, center, zoom, fit = true)
    }

    /** The list again around the middle of the map as it is now (web: "Search this area"). */
    fun searchThisArea() {
        val s = _ui.value
        if (s.categories.isEmpty()) return
        val center = viewCenter ?: return
        categoryCenter = center to viewZoom
        // (the first search of the area remembers the place; a second one keeps it)
        s.near?.let { areaFrom = it to s.categories }
        // around the map's middle now, not the place the list was opened from (Google does the same)
        _ui.update { it.copy(categoryPlaces = emptyList(), categoryLoad = Load.LOADING, categoryLive = CategoryLive(), categoryRatings = emptyMap(), categoryFuel = emptyMap(), categoryMoved = false, near = null) }
        // (the view stays as the user put it)
        loadCategory(s.categories, null, center, viewZoom, fit = false)
    }

    private fun loadCategory(categories: List<ListedKind>, near: Place?, center: LngLat, zoom: Double, fit: Boolean) {
        categoryJob?.cancel()
        val gesturesBefore = userGestures
        val server = c.settings.serverUrl
        categoryJob = viewModelScope.launch {
            try {
                // about the view, at least a walk and at most the geocoder's 25 km (around a
                // place: a few streets' walk, more where there is little)
                val radiusKm = if (near != null) 3.0 else (20_000 / 2.0.pow(zoom)).coerceIn(1.0, 25.0)
                val state = _ui.value
                val (answer, feedRadiusKm) = c.computeForServer(server) {
                    val ask = state.nearbyAsk
                    val at = state.nearbyHours?.at(now())
                    c.geocoder.nearbyPlaces(
                        categories, center, radiusKm, ask?.activeCuisine, ask?.activeFilters.orEmpty(),
                        hasIndex = c.offlineSearch.hasIndex(),
                        open = at?.let { time -> { p: Place -> p.isOpenAt(time) } },
                    )
                }
                val (found, cachedParking) = if (feedRadiusKm == null) answer.places to false else coroutineScope {
                    // Let people use the geocoder's results while the feeds look
                    // for additional stations. Fit only the finished list.
                    val feed = CategoryFeed(answer.places, gesturesBefore.takeIf { fit }, coroutineContext.job)
                    pendingFeed = feed
                    try {
                        if (answer.places.isNotEmpty()) _ui.update {
                            it.copy(categoryPlaces = answer.places, categoryFromPhone = false, categoryAt = center)
                        }
                        c.computeForServer(server) { withFeedPlaces(categories, answer.places, center, feedRadiusKm) }
                    } finally {
                        if (pendingFeed === feed) pendingFeed = null
                    }
                }
                _ui.update {
                    it.copy(categoryPlaces = found, categoryFromPhone = answer.fromPhone, categoryLoad = Load.DONE,
                        categoryAt = center, categoryParkingCachedOnly = cachedParking)
                }
                // (not after the user moved the map meanwhile: their view stays, as the web app)
                if (fit && userGestures == gesturesBefore && _ui.value.panel == Panel.CATEGORY) {
                    val fitTo = _ui.value.run { categoryFiltered(categoryFilterBase(now())) }
                    if (fitTo.isNotEmpty()) _camera.trySend(CameraCommand.Fit(bboxOf(fitTo.take(12).map { it.lngLat } + center)))
                }
                if (!answer.fromPhone) {
                    launch { loadCategoryRatings(found) }
                    loadCategoryLive(categories, found, cachedParking)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(categoryLoad = Load.ERROR, tooManyRequests = e.tooManyRequests, searchNeedsRegion = searchNeedsRegion()) }
            }
        }
    }

    /** The charging list's plug or power filter on or off. */
    fun toggleChargerFilter(filter: ChargerFilter) = _ui.update {
        it.copy(chargerFilters = if (filter in it.chargerFilters) it.chargerFilters - filter else it.chargerFilters + filter)
    }

    fun setChargerFilters(filters: Set<ChargerFilter>) = _ui.update { it.copy(chargerFilters = filters) }

    /** Ask again: the radius may change when the user changes or clears the time. */
    fun setNearbyHours(hours: NearbyHours?) {
        _ui.update { it.copy(nearbyHours = hours) }
        // Keep the failure, otherwise show loading while searching the new radius.
        if (_ui.value.categoryLoad != Load.ERROR) retryCategory()
    }

    /** A chip of the nearby list's tags (cuisine, vegan …) on or off. */
    fun toggleNearbyFilter(filter: NearbyFilter) = _ui.update {
        it.copy(nearbyFilters = if (filter in it.nearbyFilters) it.nearbyFilters - filter else it.nearbyFilters + filter)
    }

    fun setNearestFirst(on: Boolean) = _ui.update { it.copy(nearestFirst = on) }

    // ---- the parked car (web: parking/parked.ts) ---------------------------------------------

    /** For its card: whether the reminder can come, and on the minute. */
    val parkingReminder get() = c.parkingReminder

    fun parkingEnds(): Boolean = prefs.value.parked?.untilMs?.let { it > now() } == true

    private fun parkedNow(): Place? = prefs.value.parked?.let { car ->
        val app = getApplication<Application>()
        val since = clockSpan(app, car.atMs, java.time.ZoneId.systemDefault(), now = now())
        parkedPlace(car, app.getString(org.openwebmap.app.R.string.parkedCar), app.getString(org.openwebmap.app.R.string.parkedSince, since))
    }

    /** "I parked here": a new spot, without the last one's note and end. */
    fun parkHere(at: LngLat) {
        c.settings.update { it.copy(parked = ParkedCar(at.lon, at.lat, now())) }
        showParkedCar(moveMap = false)
    }

    fun showParkedCar(moveMap: Boolean = true) {
        val place = parkedNow() ?: return
        // (from a whole card over a trip: a whole one too)
        val whole = _ui.value.let { it.overTrip && it.placeDetails }
        _ui.update { it.copy(movingParked = false) }
        showPlace(place, moveMap = moveMap)
        if (whole) showPlaceDetails()
    }

    fun walkToCar() {
        parkedNow()?.let { directionsTo(it, NavigationMode.WALK) }
    }

    /** From the reminder. */
    fun openParkedCar(walk: Boolean) {
        if (nav.value != null) {
            _notices.trySend(Notice.TRIP_RUNNING)
            return
        }
        home()
        if (walk) walkToCar() else showParkedCar()
    }

    fun setMovingParked(on: Boolean) = _ui.update { it.copy(movingParked = on) }

    fun moveParked(at: LngLat) {
        editParked { it.copy(lon = at.lon, lat = at.lat) }
        val place = parkedNow() ?: return
        _ui.update { if (it.place?.id == PARKED_ID) it.copy(place = place) else it }
    }

    /** "Use my position" while moving; false without one. */
    fun moveParkedToMe(): Boolean {
        val here = if (c.location.hasPermission && c.location.isEnabled) c.location.recentFix() else null
        if (here == null) _notices.trySend(Notice.NO_LOCATION) else moveParked(here.lngLat)
        return here != null
    }

    fun editParked(change: (ParkedCar) -> ParkedCar) =
        c.settings.update { p -> p.copy(parked = p.parked?.let { withWalk(change(it)) }) }

    /**
     * How long the walk back takes from here, for the reminder. Only while the app is on the
     * screen: it doesn't follow anybody for a parking ticket.
     */
    private fun withWalk(car: ParkedCar): ParkedCar {
        val here = c.location.recentFix() ?: return car
        if (car.untilMs == null || (here.accuracyM ?: 0.0) > WALK_MAX_ACCURACY_M) return car
        val minutes = walkBackMin(here.lngLat, car.lngLat)
        // (a position that wavers by a few metres sets no new alarm every second)
        if (minutes > 0 && car.walkMin > 0 && abs(minutes - car.walkMin) <= 1) return car
        return car.copy(walkMin = minutes)
    }

    private var walkJob: Job? = null

    private fun followWalk() {
        walkJob?.cancel()
        walkJob = viewModelScope.launch {
            prefs.map { it.parked?.untilMs != null }.distinctUntilChanged().collectLatest { ends ->
                // (not while driving off with it)
                if (ends) fixes.collect { if (nav.value?.route?.mode != TravelMode.CAR) editParked { it } }
            }
        }
    }

    /** Forgets where the car was parked, and closes its card. */
    fun forgetParking() {
        c.settings.update { it.copy(parked = null) }
        if (_ui.value.place?.id != PARKED_ID) return
        // (over a trip: not to the small card this one was opened from)
        if (_ui.value.let { it.sidePanel && it.overTrip && it.placeDetails }) back()
        back()
    }

    /**
     * The charging stations (NL, LU), car parks with live counts and gas stations with prices
     * (MTS-K) that the search index doesn't have, within `radiusKm` of `center`, in the list by distance (web: CategoryPanel.tsx).
     * Also whether parking refreshes should keep using only counts stored by the server.
     */
    private suspend fun withFeedPlaces(categories: List<ListedKind>, places: List<Place>, center: LngLat, radiusKm: Double): Pair<List<Place>, Boolean> = coroutineScope {
        // a little more than the radius: the availability lookup for the list then lies inside this answer
        val box = boxAround(center, radiusKm * 1000 + 330)
        // These lookups are independent. Join in the same order as the list's tie-breaks.
        val tags = categories.flatMap { it.osmTags }.filter(::facilityTag)
        val facilities = if (tags.isEmpty()) null else async { c.http.facilities(center, radiusKm) }
        val parking = if (Category.PARKING in categories) async { c.parking.inBox(box) } else null
        val fuel = if (Category.FUEL in categories) async { c.fuel.inBox(box)?.stations.orEmpty() } else null
        val added = ArrayList<Place>()
        if (Category.CHARGING in categories) {
            val feed = try {
                c.charging.inBox(box).locations
            } catch (_: ApiException) {
                emptyList()
            }
            // (compared with the list's stations, not its cafés)
            val known = places.filter { chargingRow(it, categories) }
            for (loc in feed) {
                if (distanceM(center, loc.at) > radiusKm * 1000) continue
                // the same site as an OSM one: close, or a bit further with the operator's name
                if (known.any { p -> distanceM(p.lngLat, loc.at).let { d -> d < 40 || (d < 200 && namesOperator(p.name, loc)) } }) continue
                added += placeFromLocation(loc, getApplication<Application>().getString(org.openwebmap.app.R.string.charging))
            }
        }
        val sites = parking?.await().orEmpty()
        if (sites.isNotEmpty()) {
            val known = places.filter { parkingRow(it, categories) }
            for (site in sites) {
                if (distanceM(center, site.at) > radiusKm * 1000) continue
                // the same car park as an OSM one: close by, or a bit further under its name
                if (known.any { p -> matchesParkingSite(p.name, site, distanceM(p.lngLat, site.at)) }) continue
                added += Place(id = site.id, name = tidyName(site.name), lngLat = site.at, category = "amenity=parking")
            }
        }
        if (fuel != null) {
            // stations with prices that the search index doesn't have
            val feed = fuel.await()
            val matched = assignStations(places.filter { fuelRow(it, categories) }, feed).values.map { it.id }.toSet()
            for (station in feed) {
                if (station.id in matched || distanceM(center, station.at) > radiusKm * 1000) continue
                added += placeFromStation(station, strings.language)
            }
        }
        val base = facilities?.await()?.takeIf { it.isNotEmpty() }?.let {
            withFacilities(places, it, tags, center, radiusKm)
        } ?: places
        val found = if (added.isEmpty() && base === places) places else (base + added).sortedBy { distanceM(center, it.lngLat) }
        // An older server may know only ordinary boxes. With no feed sites, keep
        // looking up the original geocoder rows as before.
        found to (sites.isNotEmpty() && box.feedBoxes().size > 1)
    }

    /** The list's open-review summaries ("★ 4.2 (3)"), one request for the list (web: CategoryPanel). */
    private suspend fun loadCategoryRatings(places: List<Place>) {
        // (a list without its ratings is still the list)
        val ratings = try {
            c.placeInfo.reviewSummaries(places)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        if (ratings.isEmpty()) return
        _ui.update { if (it.categoryPlaces === places || it.categoryPlaces == places) it.copy(categoryRatings = ratings) else it }
    }

    /**
     * Live "2 of 4 free" for the list's charging stations and car parks, prices for its gas
     * stations (web: `useChargingAvailability`, `useParkingAvailability`, `useFuelPrices`).
     */
    private suspend fun loadCategoryLive(categories: List<ListedKind>, places: List<Place>, cachedParking: Boolean) {
        categoryLiveAt = System.currentTimeMillis()
        val chargers = places.filter { chargingRow(it, categories) }
        val parks = places.filter { parkingRow(it, categories) }
        val stations = places.filter { fuelRow(it, categories) }
        if (chargers.isEmpty() && parks.isEmpty() && stations.isEmpty()) return
        fun boxOf(list: List<Place>, pad: Double = 0.002): BBox {
            return BBox(
                list.minOf { it.lngLat.lon } - pad, list.minOf { it.lngLat.lat } - pad,
                list.maxOf { it.lngLat.lon } + pad, list.maxOf { it.lngLat.lat } + pad,
            )
        }
        val parking = HashMap<String, LiveCount>()
        val charging = HashMap<String, ChargeLocation>()
        if (chargers.isNotEmpty()) {
            val response = try {
                c.charging.inBox(boxOf(chargers))
            } catch (_: ApiException) {
                null
            }
            val now = System.currentTimeMillis()
            val complete = response != null && !response.partial
            if (complete) categoryChargingOkAt = now
            val keepLast = !complete && now - categoryChargingOkAt < CHARGING_LIST_MAX_AGE_MS
            val locations = response?.locations.orEmpty()
            for (p in chargers) {
                val loc = locationFor(locations, p)
                if (loc == null) {
                    if (keepLast) _ui.value.categoryLive.charging[p.id]?.let { charging[p.id] = it }
                    continue
                }
                // a status not reported for a day isn't shown as live (the card says how old it is)
                if (freshStatus(loc)) charging[p.id] = loc
            }
        }
        if (parks.isNotEmpty()) {
            // each feed on its own: a failed one doesn't blank the other's counts. The car parks'
            // go with a failed lookup (the charging counts above stay a while)
            val sites = try {
                c.parking.inBox(boxOf(parks, pad = 0.003), cachedOnly = cachedParking)
            } catch (_: ApiException) {
                emptyList()
            }
            for ((id, site) in assignSites(parks.map { ParkSpot(it.id, it.name, it.lngLat) }, sites)) {
                freeLabel(site)?.let {
                    parking[id] = LiveCount(it.free, it.total, parking = true, source = parkingCredit(site), standardSpacesFor = site.standardSpacesFor)
                }
            }
        }
        val fuel = HashMap<String, FuelBadge>()
        val res = if (stations.isNotEmpty()) {
            try {
                c.fuel.inBox(boxOf(stations))
            } catch (_: ApiException) {
                null
            }
        } else {
            null
        }
        if (res != null) {
            // feed stations added to the list carry their own id: theirs, and not an OSM one's
            val listed = stations.map { it.id }.toSet()
            val byId = HashMap(assignStations(stations.filter { !isFeedStation(it.id) }, res.stations.filter { it.id !in listed }))
            for (s in res.stations) if (s.id in listed) byId[s.id] = s
            val caps = stations.associate { it.id to maxPricesAt(it, res.max) }
            val kind = listFuelKind(byId.values.map { it.prices } + caps.values.mapNotNull { it?.prices })
            if (kind != null) for (p in stations) {
                val station = byId[p.id]
                val own = station?.prices?.get(kind)
                val cap = caps[p.id]?.prices?.get(kind)
                when {
                    own != null -> {
                        val feed = res.sources[station.source]
                        fuel[p.id] = FuelBadge(kind, own, max = false, source = feed?.name ?: MTSK_SOURCE, station = station, feed = feed)
                    }
                    cap != null -> fuel[p.id] = FuelBadge(kind, cap, max = true, source = caps[p.id]?.source?.let { FUEL_MAX_SOURCES[it] ?: it } ?: "")
                }
            }
        }
        _ui.update { if (it.categoryPlaces === places || it.categoryPlaces == places) it.copy(categoryLive = CategoryLive(parking, charging), categoryFuel = fuel) else it }
    }

    /** When the list's live counts were last asked for. */
    private var categoryLiveAt = 0L

    /** When the charging feed last answered for the list. */
    private var categoryChargingOkAt = 0L

    fun categoryLiveAgeMs(): Long = System.currentTimeMillis() - categoryLiveAt

    /**
     * The list's live counts and prices asked again while it is shown: the places service drops
     * charging counts that got old (web: CategoryPanel.tsx `useChargingAvailability`).
     */
    suspend fun refreshCategoryLive() {
        val s = _ui.value
        categoryLiveAt = System.currentTimeMillis()
        if (s.categoryPlaces.isEmpty() || s.categoryFromPhone) return
        try {
            loadCategoryLive(s.categories, s.categoryPlaces, s.categoryParkingCachedOnly)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // the last counts stay until the next try
        }
    }

    /**
     * A charging station's live availability (refreshed every minute while its card is open),
     * a car park's free spaces, a gas station's prices or how busy another place is (every two
     * minutes): web ChargingInfo.tsx, ParkingInfo.tsx, FuelInfo.tsx, VenueBusyness.tsx.
     */
    suspend fun refreshLive(place: Place) {
        val feed = pendingFeed
        if (feed != null && place in feed.places) {
            // Only wait for the covering box, never for the list's ratings.
            feed.job.join()
            // join also returns when another activity changed the server and
            // cancelled this feed. Don't follow it with a new request there.
            if (feed.job.isCancelled || _ui.value.placeExtras.id != place.id) return
        }
        val requestedAt = now()
        fun publish(live: PlaceLive?) = _ui.update {
            val extras = it.placeExtras
            if (extras.id != place.id) return@update it
            // A failed refresh keeps the last reading, its credit, any chart and an open report.
            val shown = live?.copy(requestedAtMs = requestedAt) ?: extras.live.copy(requestedAtMs = null)
            it.copy(placeExtras = extras.copy(live = shown))
        }
        val live = when {
            isChargingStation(place) -> try {
                val res = c.charging.inBox(boxAround(place.lngLat, 250.0))
                val found = locationFor(res.locations, place)
                PlaceLive(charger = found, chargerFetched = found?.let { res.fetched[it.source] })
            } catch (_: ApiException) {
                return publish(null)
            }
            // with its name: "P2" takes P2's count, not the closer P3's
            isCarPark(place) -> {
                val sites = c.parking.inBoxOrNull(boxAround(place.lngLat, 200.0)) ?: return publish(null)
                val site = assignSites(listOf(ParkSpot(place.id, place.name, place.lngLat)), sites)[place.id]
                // the count at once, with the chart shown so far; then the chart (cached for an
                // hour by the API: the two-minute refresh doesn't ask again)
                val shown = _ui.value.placeExtras.takeIf { it.id == place.id }?.live?.parkingTypical?.takeIf { it.id == site?.id }
                publish(PlaceLive(parking = site, parkingTypical = shown))
                if (site == null) return
                PlaceLive(parking = site, parkingTypical = c.parking.typical(site.id))
            }
            isFuelStation(place) -> {
                val res = c.fuel.inBox(boxAround(place.lngLat, 200.0)) ?: return publish(null)
                val station = if (isFeedStation(place.id)) res.stations.firstOrNull { it.id == place.id } else assignStations(listOf(place), res.stations)[place.id]
                PlaceLive(
                    fuel = station,
                    fuelSource = station?.let { res.sources[it.source] },
                    fuelMax = maxPricesAt(place, res.max),
                )
            }
            // no answer: the card keeps its chart, and drops the reading once it is too old
            else -> PlaceLive(occupancy = c.occupancy.of(place) ?: return)
        }
        publish(live)
    }

    // ---- saved places -------------------------------------------------------------------------

    init {
        viewModelScope.launch { c.places.notStored.collect { _notices.trySend(Notice.SAVED_NOT_STORED) } }
    }

    /** Changes the saved places. `change` gives null when there is no room: they stay, and the user is told. */
    private fun changeSaved(change: (List<SavedPlace>) -> List<SavedPlace>?): Boolean {
        var full = false
        c.places.update { p ->
            val next = change(p.saved)
            full = next == null
            if (next == null || next === p.saved) p else p.copy(saved = next)
        }
        if (full) _notices.trySend(Notice.SAVED_FULL)
        return !full
    }

    /** Changes the saved places, with "Undo" in a snackbar; `text` says what became of them. */
    private fun changeWithUndo(@StringRes text: Int, vararg args: String, change: (List<SavedPlace>) -> List<SavedPlace>) {
        var removal: Removal? = null
        c.places.update { p ->
            val after = change(p.saved)
            val hidden = tidyHidden(p.hiddenLists, after)
            removal = if (after === p.saved) null else Removal(text, args.toList(), p.saved, after, p.hiddenLists - hidden)
            p.copy(saved = after, hiddenLists = hidden)
        }
        removal?.let { _removals.trySend(it) }
    }

    fun toggleSaved(place: Place) {
        val mine = findSaved(places.value.saved, place)
        when {
            mine == null -> changeSaved { withSaved(it, place) }
            // its lists, note and label go with it: more than the star can bring back
            mine != SavedPlace(mine.place) -> changeWithUndo(R.string.placeRemoved, place.name) { withoutSaved(it, mine.place.id) }
            else -> changeSaved { withoutSaved(it, mine.place.id) }
        }
    }

    fun toggleLabel(place: Place, label: PlaceLabel) = changeSaved { withLabel(it, place, label) }

    /** The user's own label for a place (saving it if needed); empty removes it. */
    fun setOwnLabel(place: Place, text: String) = changeSaved { withOwnLabel(it, place, text) }

    fun setNote(id: String, note: String) = changeSaved { withNote(it, id, note) }

    fun setOnList(id: String, list: String, on: Boolean) = c.places.update { p ->
        val saved = withOnList(p.saved, id, list, on)
        p.copy(saved = saved, hiddenLists = if (on) p.hiddenLists else tidyHidden(p.hiddenLists, saved))
    }

    /** Puts a saved place on the list a typed name means: one there is, or a new one. */
    fun addToNewList(id: String, typed: String) = changeSaved { saved ->
        listNamed(listNames(saved), typed)?.let { withOnList(saved, id, it, true) } ?: saved
    }

    fun openList(list: String) {
        _ui.update { it.copy(savedList = list) }
        push(Panel.SAVED_LIST)
    }

    /** Shows a list's places on the map, or not (`list` "": those on no list). */
    fun setListShown(list: String, shown: Boolean) = c.places.update {
        it.copy(hiddenLists = if (shown) it.hiddenLists - list else it.hiddenLists + list)
    }

    /** The whole list on the map (switching it on there). */
    fun zoomToList(list: String) {
        setListShown(list, true)
        val at = places.value.saved.filter { list in it.lists }.map { it.place.lngLat }
        if (at.isEmpty()) return
        // the list, not where the phone is: no longer following it
        _ui.update { it.copy(following = false) }
        _camera.trySend(CameraCommand.Fit(bboxOf(at)))
    }

    /** Renames a list. The name of another one: the two become one, which only "Undo" can part again. */
    fun renameList(from: String, to: String) {
        val saved = places.value.saved
        val name = withRenamedList(saved, from, to).name
        val merged = name in listNames(saved) - from
        if (merged) {
            changeWithUndo(R.string.listsMerged, listTitle(from), listTitle(name)) { withRenamedList(it, from, to).saved }
        } else {
            changeSaved { withRenamedList(it, from, to).saved }
        }
        c.places.update { it.copy(hiddenLists = hiddenAfterRename(it.hiddenLists, from, name, merged)) }
        _ui.update { if (it.savedList == from) it.copy(savedList = name) else it }
    }

    /** Deletes the open list, with or without its places, and goes back to all of them. */
    fun deleteList(list: String, andPlaces: Boolean) {
        changeWithUndo(R.string.listDeleted, listTitle(list)) { withoutList(it, list, andPlaces) }
        if (_ui.value.panel == Panel.SAVED_LIST) back()
    }

    fun clearRecent() {
        val recent = places.value.recent
        if (recent.isEmpty()) return
        c.places.update { it.copy(recent = emptyList()) }
        _removals.trySend(Removal(R.string.recentCleared, recent = recent))
    }

    /** Takes a place off a list (null: the places on none), as the web app's removePlace.ts. */
    fun removeSaved(place: Place, list: String?) {
        val stays = withoutPlace(places.value.saved, place.id, list).any { it.place.id == place.id }
        if (stays && list != null) changeWithUndo(R.string.placeOffList, place.name, listTitle(list)) { withoutPlace(it, place.id, list) }
        else changeWithUndo(R.string.placeRemoved, place.name) { withoutPlace(it, place.id, list) }
    }

    fun undo(removal: Removal) = c.places.update { p ->
        val saved = if (removal.before === removal.after) p.saved else withUndone(p.saved, removal.before, removal.after)
        // Restore only the switches of lists Undo brings back. A reused name keeps its new switch.
        val restore = if (removal.removedHidden.isEmpty()) emptySet()
        else tidyHidden(removal.removedHidden - listNames(p.saved).toSet(), saved)
        p.copy(
            saved = saved,
            hiddenLists = p.hiddenLists + restore,
            // (places opened since the clearing stay in front)
            recent = if (removal.recent.isEmpty()) p.recent
            else (p.recent + removal.recent.filterNot { r -> p.recent.any { it.id == r.id } }).take(MAX_RECENT),
        )
    }

    // ---- what the tools draw on the map (map/Sketch.kt), per tool -------------------------------
    private val _sketch = MutableStateFlow<Map<String, List<Sketch>>>(emptyMap())
    val sketch: StateFlow<Map<String, List<Sketch>>> = _sketch.asStateFlow()

    /** What `tool` draws ("signals", "measure", "reach"); empty takes it away. */
    fun setSketch(tool: String, items: List<Sketch>) = _sketch.update { if (items.isEmpty()) it - tool else it + (tool to items) }

    // ---- exchanging saved places (web: SettingsPanel's DataSettings, TransferImport) ----------

    private val _importOffer = MutableStateFlow<List<SavedPlace>>(emptyList())

    /** Places of a transfer link, waiting for "Add" (web: TransferImport's dialog). */
    val importOffer: StateFlow<List<SavedPlace>> = _importOffer.asStateFlow()

    fun acceptImport() {
        val offered = _importOffer.value
        _importOffer.value = emptyList()
        // what doesn't fit into the saved places stays out
        c.places.update { it.copy(saved = mergePlaces(it.saved, offered).saved) }
    }

    fun dismissImport() {
        _importOffer.value = emptyList()
    }

    /** The import of files, from the picked files to what became of them (web: importer/ImportDialog.tsx). */
    sealed interface FileImport {
        data object Reading : FileImport
        data class Review(val review: ImportReview) : FileImport

        /** Nothing to import: `read` says why. */
        data class Empty(val read: Imported) : FileImport

        data object Saving : FileImport

        /** `n`: added, or put on a list. */
        data class Saved(val n: Int, val skipped: Int) : FileImport
    }

    private val _fileImport = MutableStateFlow<FileImport?>(null)
    val fileImport: StateFlow<FileImport?> = _fileImport.asStateFlow()
    private var importJob: Job? = null

    /** Reads the files the user picked; nothing is saved before `saveImport`. */
    fun importFiles(files: () -> List<PickedFile>) {
        importJob?.cancel()
        _fileImport.value = FileImport.Reading
        importJob = viewModelScope.launch {
            val read = withContext(Dispatchers.IO) { readFiles(files()) { ensureActive() } }
            if (!read.tracks.isNullOrEmpty()) {
                _fileImport.value = null
                previewGpx(read.tracks)
            } else {
                _fileImport.value = if (read.items.isEmpty()) FileImport.Empty(read) else FileImport.Review(ImportReview(read))
            }
        }
    }

    fun changeImport(change: (ImportReview) -> ImportReview) =
        _fileImport.update { if (it is FileImport.Review) FileImport.Review(change(it.review)) else it }

    /** Asks our search for the places the file has no exact position for: the user agreed to that. */
    fun lookUpImport() {
        val review = (_fileImport.value as? FileImport.Review)?.review ?: return
        importJob?.cancel()
        changeImport { it.copy(lookup = ImportReview.Lookup.Running(0, review.open)) }
        importJob = viewModelScope.launch {
            var done = 0
            val news = HashMap<Int, ImportItem>()
            // (not the review of other files, opened since)
            fun change(to: (ImportReview) -> ImportReview) = changeImport { if (it.read === review.read) to(it) else it }
            fun show(lookup: ImportReview.Lookup) {
                val found = news.toMap()
                news.clear()
                change { r -> r.copy(items = if (found.isEmpty()) r.items else r.items.mapIndexed { i, item -> found[i] ?: item }, lookup = lookup) }
            }
            val end = try {
                c.geocoder.locate(review.items) { i, item ->
                    news[i] = item
                    val lookup = ImportReview.Lookup.Running(++done, review.open)
                    // (the rows, and what would be saved, are worked out anew only for every 20th answer)
                    if (news.size >= 20) show(lookup) else change { it.copy(lookup = lookup) }
                }
                ImportReview.Lookup.Done
            } catch (_: CancellationException) {
                ImportReview.Lookup.Offered
            } catch (_: Exception) {
                ImportReview.Lookup.Failed
            }
            show(end)
        }
    }

    /** What was found until now stays. */
    fun stopImportLookup() {
        importJob?.cancel()
    }

    /** Saves the places chosen in the review, as many as fit. */
    fun saveImport(chosen: List<SavedPlace>) {
        if (_fileImport.value !is FileImport.Review) return
        importJob?.cancel()
        _fileImport.value = FileImport.Saving
        viewModelScope.launch {
            val merged = withContext(c.compute) {
                var last: MergedPlaces? = null
                c.places.update { now ->
                    val next = mergePlaces(now.saved, chosen).also { last = it }
                    if (next.saved === now.saved) now else now.copy(saved = next.saved)
                }
                checkNotNull(last)
            }
            _fileImport.update { if (it == FileImport.Saving) FileImport.Saved(merged.added + merged.updated, merged.skipped) else it }
        }
    }

    /** What saving the review would save. Not on the main thread: that can be thousands of places. */
    suspend fun importChoice(review: ImportReview, saved: List<SavedPlace>): ImportChoice = withContext(c.compute) {
        ImportChoice(review, saved)
    }

    fun closeImport() {
        importJob?.cancel()
        _fileImport.value = null
    }

    private fun offerTransfer(value: String) {
        viewModelScope.launch {
            val places = withContext(Dispatchers.Default) { readTransfer(value) }
            // only what would change something: "Add 3 places" that adds none would be odd
            val new = newPlaces(c.places.places.value.saved, places)
            if (new.isEmpty()) _notices.trySend(Notice.TRANSFER_NONE) else _importOffer.value = new
        }
    }

    /**
     * A list someone shared by link (web: place/SharedList.tsx): its panel, and its places as
     * dots on the map, while the panel is open (Back closes it). `list` null: the link was cut
     * short or damaged.
     */
    data class OpenedList(val list: SharedList?)

    private val _sharedList = MutableStateFlow<OpenedList?>(null)
    val sharedList: StateFlow<OpenedList?> = _sharedList.asStateFlow()

    private fun openSharedList(value: String) {
        viewModelScope.launch {
            val list = withContext(Dispatchers.Default) { readSharedList(value) }
            _sharedList.value = OpenedList(list)
            push(Panel.SHARED_LIST)
            // the list, not where the phone is: no longer following it
            if (list != null) _ui.update { it.copy(following = false) }
            // the whole list once, when it is opened
            if (list != null) _camera.trySend(CameraCommand.Fit(bboxOf(list.places.map { it.place.lngLat })))
        }
    }

    /** "Save a copy" of the opened list (`fallbackName` for a list without a name); null without one. */
    fun saveSharedCopy(fallbackName: String): SavedCopy? {
        val list = _sharedList.value?.list ?: return null
        var copy: SavedCopy? = null
        c.places.update { places -> withSavedCopy(places.saved, list, fallbackName).also { copy = it }.let { places.copy(saved = it.saved) } }
        return copy
    }

    /** The user's own saved place for one of a shared list's, if any: its card then shows it saved. */
    fun ownOr(place: Place): Place =
        c.places.places.value.saved.firstOrNull { placeKey(it.place) == placeKey(place) }?.place ?: place

    fun openSaved() = push(Panel.SAVED)
    fun openSettings() {
        // what became of the last import is no news any more
        _fileImport.update { if (it is FileImport.Empty || it is FileImport.Saved) null else it }
        push(Panel.SETTINGS)
    }

    /** Where the traffic data comes from and how fresh it is (web: traffic/TrafficPanel.tsx). */
    fun openTrafficSources() = push(Panel.TRAFFIC)

    fun openLicences() = push(Panel.LICENCES)

    /** Asks for the traffic feeds' state (the panel does, every 30 s while it is open). */
    suspend fun refreshTrafficSources() {
        val generation = trafficServerGeneration
        val sources = c.traffic.sources()
        if (generation != trafficServerGeneration) return
        _ui.update {
            if (sources == null) it.copy(trafficSourcesFailed = true)
            else it.copy(trafficSources = sources, trafficSourcesFailed = false, trafficCountries = trafficCountries(sources))
        }
    }

    // Both the panel and directions can still be waiting for an answer when the server changes.
    private var trafficServerGeneration = 0
    private var trafficCountriesJob: Job? = null

    init {
        // Another activity can change the shared server while this map is in the background.
        viewModelScope.launch {
            prefs.map { it.serverUrl }.distinctUntilChanged().drop(1).collect {
                // A live link belongs only to the server on which it was opened.
                if (_ui.value.liveView?.link != null) watchLive(null)
                trafficServerGeneration++
                trafficCountriesJob?.cancel()
                eventJob?.cancel()
                stopPreview()
                // Back from a category's card can reveal a still-loading search. Never
                // replay the old query or reuse a thumbnail signed by the previous server.
                closeSearch()
                rowMediaCache.clear()
                stopPlaceLoading()
                streetJob?.cancel()
                // A provisional station can already be open under Settings. The
                // old feed mustn't finish the list and send its ratings request
                // to the new server. Back should wait for an explicit retry.
                categoryJob?.cancel()
                areaFrom = null
                categoryChargingOkAt = 0L
                // A pending request must not retry on the new server. Once a preview
                // is usable we keep its geometry and stop just the outstanding work.
                val stage = _ui.value.routeLoad
                // A worker can already have seen the new address and stopped.
                val interrupted = stage == RouteLoad.LOADING || stage == RouteLoad.LOCATING
                _ui.update {
                    it.withoutServerList().copy(
                        routes = if (interrupted) emptyList() else it.routes,
                        routeServer = null, routeWarnings = null, along = null, optimizeLoad = Load.IDLE,
                        rentalLoad = if (it.rentalLoad == Load.LOADING) Load.ERROR else it.rentalLoad,
                        transitSearch = it.transitSearch?.let { search ->
                            fun TransitPlan.withoutPages() = copy(earlierCursor = null, laterCursor = null)
                            search.copy(
                                plan = search.plan.withoutPages(), page = null,
                                sharing = search.sharing?.let { shared ->
                                    shared.copy(load = if (shared.load == SharingLoad.LOADING) SharingLoad.ERROR else shared.load, plan = shared.plan.withoutPages(), page = null)
                                },
                            )
                        },
                        routeLoad = if (interrupted) RouteLoad.ERROR else it.routeLoad,
                        // Photo paths on cards and in the street viewer are signed by the old server.
                        placeExtras = PlaceExtras(), directory = null, street = null,
                        ev = it.ev?.takeIf { plan -> !interrupted && it.route === plan.route }?.withoutServerSuggestions(),
                        query = "", results = emptyList(), resultsFromPhone = false, searchLoad = Load.IDLE,
                        modeTimes = emptyMap(), modeTimesFor = null,
                        trafficCountries = null, trafficSources = null, trafficSourcesFailed = false,
                        stack = it.stack - Panel.EVENT, event = null, eventLoad = Load.IDLE,
                        navEvent = null, navEventLoad = Load.IDLE,
                        // A planned route still on screen hasn't been checked on this server.
                        incidents = emptyList(), planned = emptyList(), plannedFailed = it.route?.departAt != null,
                    )
                }
                trafficFeed.reset(serverChanged = true)
            }
        }
    }

    /** Which countries' live traffic is known, asked once (web: DirectionsPanel `useTrafficCountries`); asked again after a failure. */
    fun loadTrafficCountries() {
        if (_ui.value.trafficCountries != null || trafficCountriesJob?.isActive == true) return
        val generation = trafficServerGeneration
        trafficCountriesJob = viewModelScope.launch {
            val known = trafficCountries(c.traffic.sources() ?: return@launch)
            if (generation != trafficServerGeneration) return@launch
            _ui.update { it.copy(trafficCountries = known) }
        }
    }

    /** The trip's places as far as they are known (my location: where the routes were asked from). */
    fun tripPoints(): List<LngLat> {
        val s = _ui.value
        return listOfNotNull(s.from?.lngLat ?: s.routesFrom) + s.via.map { it.lngLat } + listOfNotNull(s.to?.lngLat)
    }

    // ---- directions ---------------------------------------------------------------------------

    /** The map opens a fresh planner with "Your location" as the start and no destination. */
    fun openDirections(from: Place? = null, to: Place? = null) {
        stopPreview()
        _ui.update {
            it.copy(
                from = from, to = to, via = emptyList(), routes = emptyList(), selectedRoute = 0, incidents = emptyList(), ev = null,
                following = false, // a moving position must not pull the map away from the route
                routeLoad = RouteLoad.IDLE, optimizeLoad = Load.IDLE, modeTimes = emptyMap(), modeTimesFor = null,
                transitSearch = null, itinerary = null, tripTime = null, arriveBy = false, outing = null,
                linkOptions = null, linkFuel = null, tripOnly = false,
                track = null, meeting = null,
            )
        }
        push(Panel.DIRECTIONS)
    }

    /** Directions from the device's position to a place. */
    fun directionsTo(place: Place, navigation: NavigationMode? = null) {
        if (navigation != null) c.settings.update { it.copy(mode = navigation.travelMode, transit = false) }
        openDirections(to = place)
        if (navigation == NavigationMode.TWO_WHEELER) {
            // Use the rider's scooter if configured, otherwise a motorcycle for this trip.
            val own = prefs.value.routing
            if (own.vehicle != Vehicle.SCOOTER && own.vehicle != Vehicle.MOTORCYCLE) {
                _ui.update { it.copy(linkOptions = own.copy(vehicle = Vehicle.MOTORCYCLE), tripOnly = true) }
            }
        }
        // the destination until the routes are there to fit (or if none can be found)
        _camera.trySend(CameraCommand.FlyTo(place.lngLat, max(viewZoom, 13.0)))
        loadRoutes()
    }

    /** "Your location" chosen as the start in the search list. */
    fun useMyLocationAsStart() {
        if (chooseSharedStop(null)) return
        back()
        _ui.update { it.copy(from = null) }
        loadRoutes()
    }

    /** The trip's pins can be moved on the map while it is planned (web: Markers.tsx, the directions view). */
    fun canDragWaypoints(): Boolean = _ui.value.besideCard.let { it.panel == Panel.DIRECTIONS && it.track == null }

    /**
     * Route to the dragged pin immediately (web Markers.tsx `dragend` → `routePin`).
     * Use the reverse lookup’s label if the result is less than 60 m from the pin.
     */
    fun moveWaypoint(id: String, role: String, to: LngLat): Boolean {
        if (!canDragWaypoints()) return false
        val place = pin(to)
        var moved = false
        _ui.update { s ->
            val next = when (role) {
                "start" -> s.from?.takeIf { it.id == id }?.let { s.copy(from = place) }
                "destination" -> s.to?.takeIf { it.id == id }?.let { s.copy(to = place) }
                // the same stop somewhere else: how long it takes there stays
                "stop" -> s.via.indexOfFirst { it.id == id }.takeIf { it >= 0 }
                    ?.let { i -> s.copy(via = s.via.toMutableList().apply { set(i, place.copy(visit = get(i).visit)) }) }
                else -> null
            }
            moved = next != null
            next ?: s
        }
        if (!moved) return false
        loadRoutes()
        viewModelScope.launch {
            val nearest = try {
                c.geocoder.reverse(to)
            } catch (_: ApiException) {
                null
            } ?: return@launch
            if (distanceM(nearest.lngLat, to) >= 60) return@launch
            val named = place.copy(name = nearest.name, address = nearest.address, country = nearest.country)
            _ui.update { s ->
                s.copy(
                    from = if (s.from?.id == place.id) named else s.from,
                    to = if (s.to?.id == place.id) named else s.to,
                    via = s.via.map { if (it.id == place.id) named.copy(visit = it.visit) else it },
                )
            }
        }
        return true
    }

    /** Whether `swap` keeps a destination: "my location" as the start needs a position to become one. */
    fun canSwap(): Boolean = _ui.value.to != null && (_ui.value.from != null || c.location.recentFix() != null)

    fun swap() {
        val s = _ui.value
        val to = s.to ?: return
        // Turning "my location" into a destination needs a recent position.
        val back = s.from ?: recentLocationPlace() ?: return
        _ui.update {
            val track = it.activeTrack
            it.copy(
                from = to, to = back, via = it.via.reversed(),
                track = track?.copy(points = track.points.reversed()) ?: it.track,
            )
        }
        loadRoutes()
    }

    fun setMode(mode: TravelMode) {
        // Tapping the current tab again is a fresh request, just like Refresh.
        if (!prefs.value.transit && prefs.value.mode == mode) modeComparison = null
        c.settings.update { it.copy(mode = mode, transit = false) }
        // an Outing's Tour is a walk or a ride
        _ui.update { it.copy(transitSearch = null, itinerary = null, outing = it.outing.takeIf { mode != TravelMode.CAR }) }
        // the routes on the screen stay until the new ones are there: no empty panel in between
        requestRoutes(keepShown = true)
    }

    /** Directions by public transport. */
    fun setTransit() {
        c.settings.update { it.copy(transit = true) }
        _ui.update { it.copy(routes = emptyList(), incidents = emptyList(), outing = null) }
        requestRoutes()
    }

    /** The route options of the trip: a link's, or the settings' own. */
    private val routing: RouteOptions get() = _ui.value.linkOptions ?: prefs.value.routing

    /**
     * Apply the same choice to the trip and to the phone separately. For instance, choosing
     * "avoid tolls" on a shared truck trip should also avoid tolls in my car, but keep my car.
     */
    fun setOptions(change: RouteOptions.() -> RouteOptions) = editOptions(!_ui.value.tripOnly, change)

    /** A generic vehicle's engine, range or dimensions must not change a named vehicle on the phone. */
    private val rememberVehicleDetails: Boolean
        get() = !_ui.value.tripOnly && (_ui.value.linkOptions == null || prefs.value.vehicle == null)

    fun setVehicleDetails(change: RouteOptions.() -> RouteOptions) = editOptions(rememberVehicleDetails, change)

    private fun editOptions(remember: Boolean, change: RouteOptions.() -> RouteOptions) {
        val trip = _ui.value
        val old = routing
        if (trip.linkOptions != null) _ui.update { it.copy(linkOptions = old.change()) }
        if (remember) c.settings.update { it.copy(routeOptions = it.routeOptions.change()) }
        // the battery changes where to charge, not the way (web: state.tsx `routeRequestKey`)
        if (!trip.tripOnly && routing.withBatteryOf(old) == old) planEv() else loadRoutes(keepShown = true)
    }

    /** Changing fuel alone keeps the selected route. Leaving electric also clears charging plans. */
    fun setCarFuel(fuel: CarFuel) {
        val remember = rememberVehicleDetails
        useFuel(fuel, remember)
        if (routing.electric || (remember && prefs.value.routeOptions.electric)) editOptions(remember) { copy(evRangeKm = 0) }
    }

    private fun useFuel(fuel: CarFuel?, remember: Boolean) {
        if (remember && fuel != null) c.settings.update { it.copy(carFuel = fuel) }
        _ui.update { it.copy(linkFuel = if (remember) null else fuel) }
    }

    fun setTripPrices(prices: TripPrices) = c.settings.update { it.copy(tripPrices = prices) }

    /** Where a route's published fuel prices are looked for, and in which country. */
    fun priceArea(route: Route): Pair<BBox?, String?> = route.shape.firstOrNull()?.let(::boxAtStart) to route.countries.firstOrNull()

    /** The published price around the start; null without one, or without an answer. */
    suspend fun priceAround(route: Route, energy: PaidEnergy): OpenPrice? {
        val (box, country) = priceArea(route)
        return openPrice(c.fuel.inBox(box ?: return null) ?: return null, energy, country)
    }

    /** One of the user's own vehicles drives this trip. */
    fun chooseVehicle(vehicle: OwnVehicle) {
        val fuel = vehicle.fuel?.takeIf { vehicle.kind == Vehicle.CAR }
        useFuel(fuel, !_ui.value.tripOnly || prefs.value.routeOptions.ownVehicle == vehicle.id)
        setOptions(vehicle::applyTo)
    }

    /** Keeps a new or changed vehicle on this phone and chooses it. */
    fun saveVehicle(vehicle: OwnVehicle) {
        c.settings.update { p ->
            val known = p.vehicles.any { it.id == vehicle.id }
            p.copy(vehicles = if (known) p.vehicles.map { if (it.id == vehicle.id) vehicle else it } else p.vehicles + vehicle)
        }
        changeAfterThisTrip(vehicle) { vehicle.applyTo(it) }
        chooseVehicle(vehicle)
    }

    fun deleteVehicle(vehicle: OwnVehicle) {
        c.settings.update { p -> p.copy(vehicles = p.vehicles.filter { it.id != vehicle.id }) }
        changeAfterThisTrip(vehicle) { it.anyVehicle(vehicle.kind) }
        val kind = vehicle.kind
        setOptions { anyVehicle(kind) }
    }

    /**
     * A trip with options of its own (a Tour) leaves the phone's alone. But when those have the
     * vehicle just changed or deleted, it is so after the trip too (web: state.tsx `edited`).
     */
    private fun changeAfterThisTrip(vehicle: OwnVehicle, change: (RouteOptions) -> RouteOptions) {
        if (!_ui.value.tripOnly) return
        c.settings.update { if (it.routeOptions.ownVehicle == vehicle.id) it.copy(routeOptions = change(it.routeOptions)) else it }
    }

    fun setWheelchair(on: Boolean) {
        if (!_ui.value.tripOnly) c.settings.update { it.copy(wheelchair = on) }
        _ui.update { it.copy(linkOptions = it.linkOptions?.copy(wheelchair = on)) }
        loadRoutes()
    }

    /** Ask for one match at a time. Back discards the pending trip with its search panel. */
    private fun importDirections(shared: Incoming.SharedDirections) {
        val index = shared.next
        if (index == null) {
            openTrip(Incoming.Directions(shared.stops, shared.mode, emptyMap()), useOwnOptions = true)
            return
        }
        val target = when (index) {
            0 -> SearchTarget.FROM
            shared.stops.lastIndex -> SearchTarget.TO
            else -> SearchTarget.VIA
        }
        openSearch(target, shared = shared)
        onQueryChange(shared.names.getValue(index))
    }

    private fun chooseSharedStop(place: Place?): Boolean {
        val shared = _ui.value.sharedDirections ?: return false
        val index = shared.next ?: return false
        val stops = shared.stops.toMutableList().apply { set(index, place) }
        back()
        importDirections(shared.copy(stops = stops, names = shared.names - index))
        return true
    }

    /** Only links from the web app specify routing options (e.g. step-free walks). */
    private fun openTrip(trip: Incoming.Directions, useOwnOptions: Boolean = false) {
        val transit = trip.mode == "transit"
        val mode = when (trip.mode) {
            "bicycle" -> TravelMode.BIKE
            "pedestrian" -> TravelMode.WALK
            else -> TravelMode.CAR
        }
        val own = prefs.value.routing
        val options = if (useOwnOptions) own else routeOptionsFrom(trip.params, trip.mode, own)
        c.settings.update { it.copy(mode = if (transit) it.mode else mode, transit = transit) }
        val to = trip.stops.last() ?: return
        _ui.update {
            it.copy(
                from = trip.stops.first(), to = to, via = trip.stops.drop(1).dropLast(1).filterNotNull(),
                routes = emptyList(), selectedRoute = 0, incidents = emptyList(), transitSearch = null, itinerary = null,
                tripTime = trip.timeMs, arriveBy = trip.arriveBy, linkOptions = options.takeIf { o -> o != own },
                linkFuel = null, tripOnly = options.invalidTruck,
                outing = outingFrom(trip.params, trip.mode),
                track = null, meeting = null,
            )
        }
        push(Panel.DIRECTIONS)
        _camera.trySend(CameraCommand.FlyTo(to.lngLat, max(viewZoom, 13.0)))
        loadRoutes()
    }

    // ---- trip tools (web: trip/TripTools.tsx) --------------------------------------------------

    /** The trip's start as a place: the chosen one, or where the device is. */
    private fun startPlace(): Place? = _ui.value.from ?: recentLocationPlace()

    fun recentLocationPlace(): Place? =
        c.location.recentFix()?.let { Place(id = "my-location", name = c.strings.myLocation, lngLat = it.lngLat, isMyLocation = true) }

    /** A loop of about `km` from the start and back, through three stops on a circle (web: RoundTrip). */
    fun roundTrip(km: Int, stopName: String) {
        val start = startPlace() ?: return
        val loopBearing = (_ui.value.loopBearing + 137) % 360
        val stops = roundTripPoints(start.lngLat, km * 1000.0, loopBearing, prefs.value.mode).map {
            // Keep the pin flag so toReach skips these points even though they have a label.
            pin(it, stopName).copy(isPin = true)
        }
        _ui.update { it.copy(from = start, via = stops, to = start, loopBearing = loopBearing, track = null, meeting = null) }
        loadRoutes()
    }

    fun previewGpx(tracks: List<GpxTrack>) {
        openDirections()
        _ui.update { it.copy(gpxPreview = tracks) }
        _camera.trySend(CameraCommand.Fit(bboxOf(tracks.flatMap { it.segments.flatten() })))
    }

    /** From Settings the user chooses the travel mode too, starting a fresh trip. */
    fun followTrack(track: GpxTrack, startName: String, endName: String, mode: TravelMode? = null) {
        if (mode != null) {
            c.settings.update { it.copy(mode = mode, transit = false) }
            openDirections()
        }
        setTrack(track.points, startName, endName)
    }

    private fun setTrack(track: List<LngLat>, startName: String, endName: String, junctionRoute: Route? = null) {
        _ui.update {
            it.copy(
                from = pin(track.first(), startName), to = pin(track.last(), endName), via = emptyList(),
                track = FollowedTrack(track, junctions = junctionRoute != null),
                meeting = null,
            )
        }
        if (junctionRoute == null) loadRoutes() else requestRoutes(junctionRoute = junctionRoute)
    }

    fun clearTrack() {
        _ui.update { it.copy(track = null) }
        loadRoutes()
    }

    fun setRegionalOnly(on: Boolean) {
        if (!_ui.value.tripOnly) c.settings.update { it.copy(regionalOnly = on) }
        _ui.update { it.copy(linkOptions = it.linkOptions?.copy(regionalOnly = on)) }
        loadRoutes()
    }

    fun setChances(on: Boolean) {
        c.settings.update { it.copy(chances = on) }
        loadRoutes()
    }

    fun setFewerTransfers(on: Boolean) {
        c.settings.update { it.copy(fewerTransfers = on) }
        _ui.update { it.copy(transitSearch = it.transitSearch?.copy(fewerTransfers = on)) }
        fitTransit()
    }

    fun togglePreferredMode(mode: VehicleKind) {
        c.settings.update { it.copy(preferredModes = if (mode in it.preferredModes) it.preferredModes - mode else it.preferredModes + mode) }
        _ui.update { it.copy(transitSearch = it.transitSearch?.copy(preferredModes = prefs.value.preferredModes)) }
        fitTransit()
    }

    /** A trip by junction numbers. Only the ends are stops (web: JunctionRoute). */
    suspend fun planJunctions(text: String, junctionName: (String) -> String): JunctionsOutcome {
        val numbers = parseJunctionNumbers(text) ?: return JunctionsOutcome.Invalid
        if (numbers.size < 2) return JunctionsOutcome.TooFew
        if (numbers.size > MAX_JUNCTIONS) return JunctionsOutcome.TooMany
        val mode = prefs.value.mode
        val near = _ui.value.from?.lngLat ?: viewCenter ?: return JunctionsOutcome.Failed
        val server = c.settings.serverUrl
        return try {
            val network = if (mode == TravelMode.BIKE) "cycling" else "hiking"
            when (val found = c.computeForServer(server) { c.junctions.resolve(network, numbers, near) }) {
                is JunctionsResolved.Missing -> JunctionsOutcome.Missing(found.missing, found.after)
                is JunctionsResolved.Found -> {
                    val options = routing
                    val route = c.computeForServer(server) { c.router.junctionRoute(found.points, mode, options) }
                    if (mode != prefs.value.mode || prefs.value.transit || options != routing) return JunctionsOutcome.Failed
                    setTrack(found.points, junctionName(numbers.first()), junctionName(numbers.last()), route)
                    JunctionsOutcome.Planned
                }
            }
        } catch (e: RoutingException) {
            if (e.tooFar) JunctionsOutcome.TooLong else JunctionsOutcome.Failed
        } catch (_: Exception) {
            // A server change can cancel a request while the form is still waiting.
            currentCoroutineContext().ensureActive()
            JunctionsOutcome.Failed
        }
    }

    private var meetingJob: Job? = null

    /** Cafés and restaurants around the middle of the trip's places, best for everyone first (web: MeetingPoint). */
    fun findMeetingPlaces() {
        val s = _ui.value
        val people = listOfNotNull(startPlace()) + s.via + listOfNotNull(s.to)
        if (people.size < 2) return
        val settings = prefs.value
        val search = MeetingSearch(s.meetingKey(settings) ?: return)
        val options = s.linkOptions ?: settings.routing
        meetingJob?.cancel()
        _ui.update { it.copy(meeting = search) }
        meetingJob = viewModelScope.launch {
            val result = try {
                val at = people.map { it.lngLat }
                val centre = meetingCentre(at)
                val radius = meetingRadiusKm(at, centre)
                // the middle of two towns is often a field
                val near = c.geocoder.nearby(centre, MEETING_TAGS, radius, 40).ifEmpty { c.geocoder.nearby(centre, MEETING_TAGS, minOf(25.0, radius * 3), 40) }
                val candidates = meetingCandidates(near, centre, people.size)
                val found = meetingPlaces(c.router, at, candidates, settings.mode, options)
                search.copy(load = Load.DONE, places = found)
            } catch (_: Exception) {
                search.copy(load = Load.ERROR)
            }
            // An interrupted response can be retried, but a cancelled search must never publish.
            ensureActive()
            _ui.update { state ->
                if (state.meeting != search) state
                else state.copy(meeting = result.takeIf { it.key == state.meetingKey(prefs.value) })
            }
        }
    }

    /**
     * "Directions from here" (web: the map's menu): the place as the start of the trip planned,
     * or of a new one whose destination is chosen next.
     */
    fun directionsFrom(place: Place) {
        if (Panel.DIRECTIONS in _ui.value.stack && _ui.value.gpxPreview == null) {
            while (_ui.value.panel != Panel.DIRECTIONS && back()) Unit
            _ui.update { it.copy(from = place, track = null) }
            loadRoutes()
            return
        }
        openDirections(from = place)
        openSearch(SearchTarget.TO)
    }

    // ---- reachable area (web: reach/ReachPanel.tsx) ----------------------------------------

    private var reachJob: Job? = null

    /** The area reachable from a place, the way one travels. */
    fun showReach(place: Place) {
        val p = prefs.value
        _ui.update { it.copy(reach = ReachUi(place, p.mode, it.reach?.minutes ?: if (p.transit) 60 else REACH_DEFAULT_MINUTES, transit = p.transit)) }
        push(Panel.REACH)
        loadReach()
    }

    fun setReachMinutes(minutes: Int) {
        _ui.update { it.copy(reach = it.reach?.copy(minutes = minutes)) }
        loadReach()
    }

    /** As the web app's mode tabs: the app's travel mode, directions included. */
    fun setReachMode(mode: TravelMode) {
        c.settings.update { it.copy(mode = mode, transit = false) }
        _ui.update { it.copy(reach = it.reach?.copy(mode = mode, transit = false)) }
        loadReach()
    }

    fun setReachTransit() {
        c.settings.update { it.copy(transit = true) }
        _ui.update { it.copy(reach = it.reach?.copy(transit = true)) }
        loadReach()
    }

    fun setReachTime(time: Long) {
        _ui.update { it.copy(reach = it.reach?.copy(time = time)) }
        loadReach()
    }

    private fun loadReach() {
        val reach = _ui.value.reach ?: return
        reachJob?.cancel()
        setSketch("reach", emptyList())
        val leaving = leavingFrom(reach.time, System.currentTimeMillis())
        _ui.update {
            it.copy(reach = it.reach?.copy(load = Load.LOADING, leaving = leaving, refusal = null, area = emptyList(), transitArea = null))
        }
        if (reach.transit) {
            loadTransitReach(reach, leaving)
            return
        }
        val options = routing
        reachJob = viewModelScope.launch {
            val area = try {
                c.router.isochrone(reach.place.lngLat, reachChoice(false, reach.minutes).second, reach.mode, options)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive()
                _ui.update { it.copy(tooManyRequests = e.tooManyRequests, reach = it.reach?.copy(load = Load.ERROR)) }
                return@launch
            }
            ensureActive()
            _ui.update { it.copy(reach = it.reach?.copy(load = Load.DONE, area = area)) }
            setSketch("reach", area.map { Sketch.Area(it, "reach", REACH_FILL, 0.18f, outline = REACH_LINE) })
            _camera.trySend(CameraCommand.Fit(bboxOf(area.flatMap { it.first() } + reach.place.lngLat)))
        }
    }

    private fun loadTransitReach(reach: ReachUi, leaving: Long) {
        val server = c.settings.serverUrl
        val minutes = reachChoice(true, reach.minutes).second
        val regionalOnly = prefs.value.regionalOnly
        val filters = routing.transitFilters
        reachJob = viewModelScope.launch {
            val area = try {
                c.computeForServer(server) { c.transit.area(reach.place.lngLat, minutes, leaving, regionalOnly, filters) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val refusal = (e as? TransitException)?.let { if (it.busy) R.string.transitBusy else if (it.noRoute) R.string.reachNoTransit else null }
                _ui.update { it.copy(tooManyRequests = e.tooManyRequests, reach = it.reach?.copy(load = Load.ERROR, refusal = refusal)) }
                return@launch
            }
            _ui.update { it.copy(reach = it.reach?.copy(load = Load.DONE, transitArea = area)) }
            setSketch("reach", area.steps.flatMap { step -> reachSketch(step, minutes, c.strings.minutesShort(step.minutes)) })
            val edges = area.steps.flatMap { step -> step.polygons.flatMap { it.first() } }
            if (edges.isNotEmpty()) _camera.trySend(CameraCommand.Fit(bboxOf(edges + reach.place.lngLat)))
        }
    }

    // ---- street photos (web: street/StreetViewer.tsx) --------------------------------------

    private var streetJob: Job? = null

    suspend fun streetViewpoints(area: StreetArea, server: String): List<StreetPicture>? =
        c.computeForServer(server) { c.placeInfo.streetViewpoints(area, server) }

    /** A dot's picture is already known. A nearby search could pick a different one. */
    fun openViewpoint(picture: StreetPicture, server: String) {
        if (server != c.settings.serverUrl || c.offlineActive) return
        streetJob?.cancel()
        val at = LngLat(picture.lngLat[0], picture.lngLat[1])
        _ui.update { it.copy(street = StreetUi(at, server, picture = picture, load = Load.DONE)) }
    }

    /** The street photo nearest to `at`; `name`: whose (a place's), null from the map. */
    fun openStreetPhotos(at: LngLat, name: String? = null) {
        _ui.update { it.copy(street = StreetUi(at, c.settings.serverUrl, name)) }
        loadStreet { server -> c.placeInfo.streetPicture(at, server) }
    }

    /** The one before or after in its sequence. */
    fun streetStep(ref: StreetPictureRef?) {
        if (ref == null) return
        loadStreet { server -> c.placeInfo.streetPicture(ref, server) }
    }

    fun closeStreetPhotos() {
        streetJob?.cancel()
        _ui.update { it.copy(street = null) }
    }

    private fun loadStreet(ask: suspend (String) -> StreetResult) {
        val server = _ui.value.street?.server ?: return
        streetJob?.cancel()
        _ui.update { it.copy(street = it.street?.copy(load = Load.LOADING)) }
        streetJob = viewModelScope.launch {
            val result = c.computeForServer(server) { ask(server) }
            _ui.update { s ->
                val street = s.street ?: return@update s
                s.copy(
                    street = when (result) {
                        is StreetResult.Found -> street.copy(picture = result.picture, load = Load.DONE)
                        // none near: no picture of before stays (a step finds one or fails)
                        StreetResult.None -> street.copy(picture = null, load = Load.DONE)
                        StreetResult.Failed -> street.copy(load = Load.ERROR)
                    },
                )
            }
        }
    }

    // ---- distance measuring (web: measure/MeasureTool.tsx) ---------------------------------

    fun startMeasure(at: LngLat) {
        _ui.update { it.copy(measure = listOf(at)) }
        push(Panel.MEASURE)
        drawMeasure()
    }

    fun measureAdd(at: LngLat) {
        _ui.update { s -> s.measure?.let { s.copy(measure = it + at) } ?: s }
        drawMeasure()
    }

    /** The last point off again; the first stays. */
    fun measureUndo() {
        _ui.update { s -> s.measure?.takeIf { it.size > 1 }?.let { s.copy(measure = it.dropLast(1)) } ?: s }
        drawMeasure()
    }

    private fun drawMeasure() {
        val points = _ui.value.measure.orEmpty()
        setSketch(
            "measure",
            listOfNotNull(points.takeIf { it.size > 1 }?.let { Sketch.Path(it, "measure", MEASURE_COLOR, 2.5f) }) +
                points.map { Sketch.Dot(it, "measure", MEASURE_COLOR) },
        )
    }

    /** The link of the trip on the screen, for the web app and this app (web: RouteActions' share). */
    fun tripLink(forShortcut: Boolean = false): String? {
        val s = _ui.value
        val to = s.to ?: return null
        // a link leaves "my location" empty for whoever opens it: as the destination (a swapped
        // trip) that is no trip, and the user's position isn't put in a link
        if (to.isMyLocation) return null
        val p = prefs.value
        if (p.serverUrl.isEmpty()) return null
        // A reusable shortcut always leaves now, even when pinned from a scheduled journey. The
        // stays belong to it, the times on the clock were for that day.
        val via = if (!forShortcut) s.via else s.via.map { stop -> stop.copy(visit = stop.visit?.stayMin?.let { Visit(it) }) }
        return directionsLink(
            p.serverUrl, listOf(s.from) + via + to, p.mode, p.transit, routing,
            if (forShortcut) null else s.tripTime, !forShortcut && s.arriveBy, s.outing,
        )
    }

    /** The route on the screen as a GPX file's text (web: RouteActions' "Export GPX"). */
    fun tripGpx(): String? {
        val s = _ui.value
        val route = s.route ?: return null
        val to = s.to ?: return null
        val start = s.from ?: Place(id = "my-location", name = c.strings.myLocation, lngLat = route.shape.first(), isMyLocation = true)
        val stops = listOf(start) + s.via + to
        return toGPXRoute(stops.joinToString(" → ") { it.name }, route.shape, stops.map { it.name to it.lngLat })
    }

    /** When to leave (or to arrive); null: now. */
    fun setTripTime(time: Long?, arriveBy: Boolean) {
        _ui.update { it.copy(tripTime = time, arriveBy = arriveBy && time != null) }
        // a walk or ride doesn't depend on the clock (an Outing's time is only its Approach's)
        if (prefs.value.transit || prefs.value.mode == TravelMode.CAR) loadRoutes()
    }

    // ---- an Outing (web: outing/OutingCard.tsx) -------------------------------------------------

    /** Starts an Outing around the walk or ride (it is the Tour), changes how it goes, or ends it (null). */
    fun setOuting(approach: ApproachMode?) {
        _ui.update { it.copy(outing = approach?.let { a -> it.outing?.copy(approach = a) ?: OutingSettings(a) }) }
    }

    private val outingDeps = object : OutingDeps {
        override suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit) = c.transit.plan(q, beforeLongWalk = beforeLongWalk)
        // one route, no alternatives or labels: only the first is used
        override suspend fun route(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime?) =
            listOf(c.router.liveRoute(waypoints, mode, options, id = "outing", planned = planned))
        // named car parks from search, and those OSM marks for hikers (hiking=yes) from the
        // transit service, which search doesn't know
        override suspend fun parkings(near: LngLat) = coroutineScope {
            val hikers = async {
                runCatching { c.transit.hikersCarParks(near, (PARKING_RADIUS_KM * 1000).toInt(), getApplication<Application>().getString(org.openwebmap.app.R.string.outingHikersParking)) }
                    .getOrElse { if (it is CancellationException) throw it else emptyList() }
            }
            val named = c.geocoder.nearby(near, listOf("amenity:parking"), PARKING_RADIUS_KM, 20)
            hikers.await() + named
        }
    }

    // ---- a designed Tour (web: outing/DesignTour.tsx, outing/design.ts) -------------------------

    private val designDeps = object : DesignDeps {
        override suspend fun starts(goal: LngLat, sac: Int) = c.transit.tourStarts(goal, sac)
        override suspend fun plan(q: TransitQuery) = c.transit.planOnce(q)
        override suspend fun drive(from: LngLat, to: LngLat) =
            c.router.liveRoute(listOf(from, to), TravelMode.CAR, RouteOptions(), id = "design")
        override suspend fun hike(points: List<LngLat>, options: RouteOptions) =
            c.router.liveRoute(points, TravelMode.WALK, options, id = "design", elevation = true)
    }

    private var designJob: Job? = null

    /** Proposes Tours to `goal` (by public transport or by car); null closes the proposals. */
    fun designTourTo(goal: Place?, approach: ApproachMode = ApproachMode.TRANSIT) {
        designJob?.cancel()
        if (goal == null) {
            _ui.update { it.copy(tourDesign = null) }
            return
        }
        _ui.update { it.copy(tourDesign = TourDesign(goal, approach)) }
        designJob = viewModelScope.launch {
            fun done(status: OutingStatus, found: DesignResult = DesignResult(emptyList(), 0)) =
                _ui.update { u ->
                    u.copy(tourDesign = u.tourDesign?.takeIf { it.goal.id == goal.id }?.copy(status = status, suggestions = found.suggestions, starts = found.starts))
                }
            // from Home, else where the device is (as an Outing)
            val home = c.places.places.value.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place?.lngLat
                ?: c.location.awaitRecentFix(15_000)?.lngLat
                ?: return@launch done(OutingStatus.NO_START)
            _ui.update { u -> u.copy(tourDesign = u.tourDesign?.copy(home = home)) }
            val s = _ui.value
            // a Tour is a hike: the hiking level chosen counts, a wheelchair doesn't hike up
            val input = DesignInput(goal, home, approach, s.tripTime, s.arriveBy, routing.copy(wheelchair = false), prefs.value.regionalOnly)
            try {
                done(OutingStatus.DONE, designTour(input, designDeps, getApplication<Application>().getString(org.openwebmap.app.R.string.outingHikersParking)))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                done(OutingStatus.FAILED)
            }
        }
    }

    /** A new hike starts with the phone's regional setting, as in designTourTo, even after a linked trip. */
    private val newHikeOptions: RouteOptions
        get() = routing.copy(walkType = WalkType.HIKE, wheelchair = false, regionalOnly = prefs.value.regionalOnly)

    /** A proposed Tour becomes the trip: start → goal → end as a hike, with an Outing around it. */
    fun chooseTour(s: TourSuggestion) {
        val design = _ui.value.tourDesign ?: return
        designJob?.cancel()
        // The Outing leaves when the Tour was designed to.
        startHike(s.start.place, s.end.place, s.leave, design.approach, via = listOf(design.goal))
    }

    private fun startHike(
        from: Place, to: Place, leave: Long, approach: ApproachMode, via: List<Place> = emptyList(), track: FollowedTrack? = null,
    ) {
        c.settings.update { it.copy(mode = TravelMode.WALK, transit = false) }
        _ui.update {
            it.copy(
                from = from, via = via, to = to, track = track,
                routes = emptyList(), selectedRoute = 0, incidents = emptyList(), transitSearch = null, itinerary = null,
                tripTime = leave, arriveBy = false,
                linkOptions = newHikeOptions, tripOnly = true,
                outing = OutingSettings(approach), tourDesign = null,
                meeting = null,
            )
        }
        push(Panel.DIRECTIONS)
        loadRoutes()
    }

    private var hikesJob: Job? = null

    /**
     * Hikes by public transport: the Stages a trip from home reaches, or (`route`) those of a
     * route picked on the map (web: state.tsx `showHikes`). The day: the time chosen for trips,
     * else this morning or the next.
     */
    fun showHikes(route: HikesRoute? = null) {
        // this morning where the trip or the route begins
        val start = route?.at ?: c.places.places.value.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place?.lngLat
        val zone = start?.let(::zoneAt) ?: java.time.ZoneId.systemDefault()
        _ui.update { it.copy(hikes = HikesUi(timeMs = it.tripTime ?: hikingDay(System.currentTimeMillis(), zone), route = route)) }
        push(Panel.HIKES)
        loadHikes()
    }

    fun setHikesLength(i: Int) {
        // (the chosen chip again: nothing to ask)
        if (_ui.value.hikes?.length == i) return
        _ui.update { u -> u.copy(hikes = u.hikes?.copy(length = i)) }
        loadHikes()
    }

    fun setHikesTravel(i: Int) {
        if (_ui.value.hikes?.travel == i) return
        _ui.update { u -> u.copy(hikes = u.hikes?.copy(travel = i)) }
        loadHikes()
    }

    private fun loadHikes() {
        hikesJob?.cancel()
        val asked = _ui.value.hikes ?: return
        _ui.update { it.copy(hikes = asked.copy(status = HikesStatus.BUSY, stages = emptyList())) }
        hikesJob = viewModelScope.launch {
            fun done(status: HikesStatus, stages: List<Stage> = emptyList()) =
                _ui.update { u -> u.copy(hikes = u.hikes?.takeIf { it.route == asked.route && it.length == asked.length && it.travel == asked.travel }?.copy(status = status, stages = stages)) }
            // from Home, else where the device is (as an Outing by public transport)
            val home = if (asked.route != null) null
            else c.places.places.value.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place?.lngLat
                ?: c.location.awaitRecentFix(15_000)?.lngLat
                ?: return@launch done(HikesStatus.NO_START)
            val request = hikesRequest(STAGE_LENGTHS[asked.length], asked.route, home, asked.timeMs, TRAVEL_TIMES[asked.travel])
            try {
                val stages = c.transit.hikes(request)
                done(HikesStatus.DONE, stages)
                // the Stages in view
                val all = stages.flatMap(::stageLine)
                if (all.size >= 2) _camera.trySend(CameraCommand.Fit(bboxOf(all)))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: HikesException) {
                done(
                    when {
                        e.unknownRoute -> HikesStatus.UNKNOWN_ROUTE
                        e.unavailable -> HikesStatus.UNAVAILABLE
                        else -> HikesStatus.FAILED
                    },
                )
            } catch (_: Exception) {
                done(HikesStatus.FAILED)
            }
        }
    }

    /**
     * A Stage becomes the trip: from its first stop along the route to its last, a hike with an
     * Outing by public transport around it that leaves on the day of the hike.
     */
    fun chooseStage(stage: Stage) {
        val hikes = _ui.value.hikes ?: return
        hikesJob?.cancel()
        val (from, to, track) = stageTrip(stage)
        startHike(from, to, hikes.timeMs, ApproachMode.TRANSIT, track = FollowedTrack(track))
    }

    // (after the fields above) the Outing is planned again when its Tour, its time or how it goes changes
    init {
        viewModelScope.launch {
            combine(_ui, prefs, c.places.places) { u, p, places ->
                val tour = u.routes.getOrNull(u.selectedRoute)
                if (u.outing == null || tour == null || p.transit || p.mode == TravelMode.CAR || u.routeLoad != RouteLoad.READY) null
                // the Tour by its ends, length and time (the route is replaced when its labels arrive)
                else listOf(
                    u.outing, tour.shape.firstOrNull(), tour.shape.lastOrNull(), tour.lengthM, tour.timeS, u.tripTime, u.arriveBy,
                    places.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place?.lngLat, u.linkOptions ?: p.routing,
                )
            }.distinctUntilChanged().collectLatest { key ->
                if (key == null) {
                    _ui.update { it.copy(outingPlan = null, outingStatus = OutingStatus.IDLE) }
                    return@collectLatest
                }
                val s = _ui.value
                val outing = s.outing ?: return@collectLatest
                val tour = s.routes.getOrNull(s.selectedRoute) ?: return@collectLatest
                _ui.update { it.copy(outingPlan = null, outingStatus = OutingStatus.BUSY) }
                // from the chosen place, else Home, else where the device is
                val start = outing.from
                    ?: c.places.places.value.saved.firstOrNull { it.label == PlaceLabel.HOME }?.place
                    ?: c.location.awaitRecentFix(15_000)?.let { Place(id = "my-location", name = c.strings.myLocation, lngLat = it.lngLat, isMyLocation = true) }
                _ui.update { it.copy(outingStart = start) }
                val home = start?.lngLat
                if (home == null) {
                    _ui.update { it.copy(outingPlan = null, outingStatus = OutingStatus.NO_START) }
                    return@collectLatest
                }
                val input = OutingInput(home, tour, outing.approach, s.tripTime, s.arriveBy, routing)
                val status = try {
                    val plan = planOuting(input, outingDeps)
                    _ui.update { it.copy(outingPlan = plan) }
                    OutingStatus.DONE
                } catch (e: OutingException) {
                    if (e.part == "approach") OutingStatus.NO_APPROACH else OutingStatus.NO_RETURN
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    OutingStatus.FAILED
                }
                _ui.update { it.copy(outingStatus = status) }
            }
        }
    }

    // ---- offline ----------------------------------------------------------------------------

    /** Regions offered in an earlier run of the app: not offered again (#136), each shows in one
     * run only; the offline settings list them all. (Before the init below: it reads them at once.) */
    private val offeredBefore = c.settings.offlineOffersShown()

    /** Regions whose offer was closed (this run of the app): gone at once. */
    private val offersClosed = mutableSetOf<String>()

    init {
        // the connection comes and goes, a region arrives: the map follows
        viewModelScope.launch {
            c.connectivity.online.collect { online ->
                refreshOffline()
                if (online) resumeLiveViewer()
            }
        }
        viewModelScope.launch {
            c.offline.installed.collect {
                regionSuggestions.regionsChanged()
                modeComparison = null
                refreshOffline()
                refreshOffer()
                // a region arrived: the timeline's visits without a name may have one now
                c.visitNames.clear()
            }
        }
        viewModelScope.launch { c.offline.download.collect { refreshOffer() } }
        // an area around a route arrived or went: the map follows as for a region
        viewModelScope.launch {
            c.routeAreas.areas.collect {
                modeComparison = null
                refreshOffline()
            }
        }
        viewModelScope.launch { c.settings.prefs.collect { refreshOffline() } }
    }

    /**
     * The region to offer on the map, as other map apps do: looking at a place (zoomed in)
     * that a region of the server covers, not on the phone and not being downloaded, the
     * smallest such region.
     */
    private fun refreshOffer() {
        val at = viewCenter
        val installed = c.offline.installed.value.map { it.id }.toSet()
        val download = c.offline.download.value
        // the region of the place is the smallest whose box holds it (the boxes overlap: Bayern's
        // reaches Reutlingen); on the phone already, or closed, there is nothing to offer here
        val here = if (at == null || viewZoom < OFFER_MIN_ZOOM) null
        else (_ui.value.offlineAvailable.orEmpty() + c.offline.installed.value)
            .filter { it.contains(at) }
            .minByOrNull { r -> r.bounds?.let { (it.east - it.west) * (it.north - it.south) } ?: Double.MAX_VALUE }
        val offer = here?.takeIf { it.id !in installed && !download.scheduled(it.id) && it.id !in offersClosed && it.id !in offeredBefore }
        _ui.update { if (it.offlineOffer == offer) it else it.copy(offlineOffer = offer) }
    }

    /** Downloads the region offered on the map, and shows how it goes. */
    fun downloadOffer() {
        val region = _ui.value.offlineOffer ?: return
        downloadRegion(region)
        push(Panel.OFFLINE)
    }

    /** The offer is on the screen: in the next run of the app it is not offered again. */
    fun offerShown(region: OfflineRegion) = c.settings.offlineOfferShown(region.id)

    fun closeOffer() {
        _ui.value.offlineOffer?.let { offersClosed += it.id }
        refreshOffer()
    }

    /** Which downloaded region the map is drawn from: the one under the middle of the view. */
    private fun refreshOffline() {
        val active = c.offlineActive
        if (active) modeComparison = null
        val at = viewCenter ?: c.location.anyFix()?.lngLat
        // the region under the middle of the view, or the nearest one: looking just past a
        // region's edge must not take its map away
        val region = if (active && at != null) regionNear(c.offlineAll(), at) else null
        val file = region?.let { c.mapFileOf(it).path }
        val covered = region != null && at != null && region.contains(at)
        val canGoOnline = c.settings.prefs.value.offline && c.connectivity.online.value
        // Keep the results already shown with the route, but don't mix in late estimates
        // from a different router. Only another explicit plan asks for times again.
        if (modeTimesJob?.isActive == true && _ui.value.modeTimesFor?.routerChanged() == true) modeTimesJob?.cancel()
        val switched = _ui.value.offline != active
        _ui.update {
            if (it.offline == active && it.canGoOnline == canGoOnline && it.offlineMap == file && it.offlineCovered == covered) it
            else it.copy(offline = active, canGoOnline = canGoOnline, offlineMap = file, offlineCovered = covered)
        }
        // (the offline map has no photos, and the map may stay where it is)
        if (switched) refreshImagery()
        syncTraffic()
    }

    fun openOffline() {
        push(Panel.OFFLINE)
        loadOfflineRegions()
    }

    fun pickOfflineArea(box: OfflineBox? = null) {
        val at = viewCenter ?: prefs.value.camera?.let { LngLat(it.first, it.second) } ?: currentFix()?.lngLat ?: LngLat(10.0, 51.0)
        onMapMovedByUser()
        _ui.update { it.copy(offlineBox = box ?: OfflineBox.around(at)) }
        push(Panel.OFFLINE_AREA)
    }

    fun selectOfflineBox(box: OfflineBox) = _ui.update { it.copy(offlineBox = box) }

    suspend fun estimateOfflineBox(box: OfflineBox, name: String, server: String) = c.offline.estimate(box, name, server)

    fun downloadBox(region: OfflineRegion, server: String) {
        if (server != c.settings.serverUrl || _ui.value.offlineBox?.id != region.id) return
        // Download only the build whose costs were shown. A new build needs a new estimate.
        c.offline.start(region, server)
        back()
    }

    // ---- the timeline (docs/research/2026-12-timeline.md) -------------------------------------

    /** The timeline records (its service runs). */
    val timelineRecording: StateFlow<Boolean> = c.timeline.recording

    private var timelineJob: Job? = null

    /** Switches the recording on or off; on needs the precise location (the screen asks for it first). */
    fun setTimeline(on: Boolean) = c.timeline.setEnabled(on)

    val hasPreciseLocation: Boolean get() = c.location.hasPrecisePermission

    /** The recording resumes by itself after a restart (location "all the time"). */
    val timelineResumes: Boolean get() = c.timeline.hasBackgroundAccess()

    /** The view before the timeline showed a day: back there when it closes (not saved meanwhile). */
    private var beforeTimeline: CameraCommand? = null

    private fun viewNow(): CameraCommand? = viewCenter?.let {
        if (prefs.value.camera == null && _ui.value.liveView == null) CameraCommand.Overview else CameraCommand.FlyTo(it, viewZoom)
    }

    fun openTimeline(day: java.time.LocalDate = java.time.LocalDate.now()) {
        if (_ui.value.panel != Panel.TIMELINE) beforeTimeline = viewNow()
        _ui.update { it.copy(timeline = TimelineDay(day)) }
        push(Panel.TIMELINE)
        loadTimeline(fit = true)
    }

    /** The past day's view goes with it: the map where it was before, saved as where the app opens. */
    private fun leaveTimeline() {
        timelineJob?.cancel()
        setSketch("timeline", emptyList())
        beforeTimeline?.let { _camera.trySend(it) }
        beforeTimeline = null
    }

    /** The day before (-1) or after (+1); not past today. */
    fun timelineStep(days: Long) {
        val now = _ui.value.timeline ?: return
        val day = now.day.plusDays(days)
        if (day.isAfter(java.time.LocalDate.now())) return
        _ui.update { it.copy(timeline = TimelineDay(day)) }
        loadTimeline(fit = true)
    }

    /** Changes the day on the screen if it is still `day`: an answer that comes late, for another day, changes nothing. */
    private fun updateDay(day: java.time.LocalDate, change: (TimelineDay) -> TimelineDay) = _ui.update { s ->
        val shown = s.timeline
        if (shown == null || shown.day != day) s else s.copy(timeline = change(shown))
    }

    /**
     * Computes the day on the screen from the stored positions (on a background thread), draws
     * it, then names its visits one after another (on the phone: `VisitNames`).
     */
    private fun loadTimeline(fit: Boolean) {
        val shown = _ui.value.timeline ?: return
        timelineJob?.cancel()
        timelineJob = viewModelScope.launch {
            val (from, to) = dayBounds(shown.day)
            val (deletionCount, segments) = try {
                withContext(Dispatchers.Default) {
                    val count = c.timeline.positions.deletionCount
                    // (a little past the end too: a trip across midnight runs on to its next position)
                    val points = c.timeline.positions.between(from - TIMELINE_LOOKBACK_MS, to + TIMELINE_LOOKAHEAD_MS)
                    count to org.openwebmap.app.core.timeline.clip(org.openwebmap.app.core.timeline.segment(points), from, to)
                }
            } catch (e: android.database.SQLException) {
                android.util.Log.w("OpenWebMap", "timeline: not readable", e)
                updateDay(shown.day) { it.copy(load = Load.ERROR) }
                return@launch
            }
            updateDay(shown.day) { it.copy(load = Load.DONE, segments = segments, deletionCount = deletionCount) }
            drawTimeline()
            if (fit) {
                val all = segments.flatMap { it.extent() }
                if (all.isNotEmpty()) _camera.trySend(CameraCommand.Fit(bboxOf(all)))
            }
            for (visit in segments.filterIsInstance<org.openwebmap.app.core.timeline.Visit>()) {
                if (_ui.value.timeline?.names?.containsKey(visit.startMs) == true) continue
                val name = withContext(Dispatchers.IO) { c.visitNames.of(visit) }
                updateDay(shown.day) {
                    it.copy(names = if (name == null) it.names else it.names + (visit.startMs to name), looked = it.looked + visit.startMs)
                }
            }
        }
    }

    /**
     * Asks the server what is at a visit the phone has no name for (the user's tap: this one
     * place leaves the phone, docs/research/2026-12-timeline.md "Naming"), and keeps the answer
     * on the phone for the next time.
     */
    fun timelineLookUp(visit: org.openwebmap.app.core.timeline.Visit) {
        val shown = _ui.value.timeline ?: return
        if (visit !in shown.segments) return
        val day = shown.day
        fun mark(on: Boolean) = updateDay(day) { it.copy(asking = if (on) it.asking + visit.startMs else it.asking - visit.startMs) }
        mark(true)
        viewModelScope.launch {
            val place = try {
                // the server itself (asked for), not the phone's regions that had no name
                c.serverGeocoder.reverse(visit.center)
            } catch (_: ApiException) {
                mark(false)
                _notices.trySend(Notice.LOOKUP_FAILED)
                return@launch
            }
            mark(false)
            // (a place without a name of its own is "?": its address names it)
            val name = place?.let { p -> p.name.takeIf { it != "?" } ?: p.address }
            if (name == null) {
                _notices.trySend(Notice.LOOKUP_NOTHING)
                return@launch
            }
            fun TimelineDay.hasVisit() = deletionCount == shown.deletionCount &&
                segments.any { it is org.openwebmap.app.core.timeline.Visit && it.startMs == visit.startMs }
            if (_ui.value.timeline?.takeIf { it.day == day }?.hasVisit() != true) return@launch
            val kept = withContext(Dispatchers.IO) {
                c.timeline.positions.addName(org.openwebmap.app.core.timeline.LookedUpName(visit.startMs, visit.center, name), shown.deletionCount)
            }
            // Deletion can also finish between the write and returning to the screen.
            if (kept) updateDay(day) {
                if (!it.hasVisit()) it else it.copy(names = it.names + (visit.startMs to org.openwebmap.app.core.timeline.VisitName(name)))
            }
        }
    }

    private fun drawTimeline() {
        setSketch("timeline", _ui.value.timeline?.let(::timelineSketch).orEmpty())
    }

    /** A visit or trip picked in the list: the map shows it. */
    fun timelineSelect(segment: org.openwebmap.app.core.timeline.Segment) {
        _ui.update { s -> s.copy(timeline = s.timeline?.copy(selected = segment.startMs)) }
        drawTimeline()
        val extent = segment.extent()
        if (extent.size == 1) _camera.trySend(CameraCommand.FlyTo(extent[0], max(viewZoom, 16.0)))
        else if (extent.size > 1) _camera.trySend(CameraCommand.Fit(bboxOf(extent)))
    }

    /** Deletes the day on the screen, every position of it. */
    fun deleteTimelineDay() {
        val day = _ui.value.timeline?.day ?: return
        val (from, to) = dayBounds(day)
        viewModelScope.launch {
            withContext(Dispatchers.IO) { c.timeline.deleteBetween(from, to) }
            if (_ui.value.timeline?.day == day) timelineJob?.cancel()
            updateDay(day) { TimelineDay(day, Load.DONE) }
            drawTimeline()
        }
    }

    /** Deletes the whole timeline. */
    fun deleteTimelineAll() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { c.timeline.deleteAll() }
            timelineJob?.cancel()
            _ui.update { s -> s.copy(timeline = s.timeline?.let { TimelineDay(it.day, Load.DONE) }) }
            drawTimeline()
        }
    }

    private fun visitName(v: org.openwebmap.app.core.timeline.Visit): String? = _ui.value.timeline?.names?.get(v.startMs)?.name

    /** The day on the screen as a file (written where the user picks). */
    fun timelineGpx(): String = org.openwebmap.app.core.timeline.timelineToGPX(_ui.value.timeline?.segments.orEmpty(), ::visitName)

    fun timelineGeoJson(): String = org.openwebmap.app.core.timeline.timelineToGeoJSON(_ui.value.timeline?.segments.orEmpty(), ::visitName)

    /**
     * Every recorded position as GPX, one track per day (the whole history, to keep or move
     * elsewhere), written to `out` a day at a time. Blocking: call it off the main thread.
     */
    fun timelineAllGpx(out: java.io.Writer) {
        val zone = java.time.ZoneId.systemDefault()
        val days = c.timeline.positions.span()?.let { (first, last) ->
            val end = java.time.Instant.ofEpochMilli(last).atZone(zone).toLocalDate()
            generateSequence(java.time.Instant.ofEpochMilli(first).atZone(zone).toLocalDate()) { it.plusDays(1) }
                .takeWhile { !it.isAfter(end) }
                .map { day -> dayBounds(day, zone).let { (from, to) -> c.timeline.positions.between(from, to) } }
        }
        org.openwebmap.app.core.timeline.writePointsGPX(days ?: emptySequence(), out)
    }

    // ---- recorded drives (docs/android.md#recorded-drives) ------------------------------------

    private var driveJob: Job? = null

    /** The view before a drive was shown (see [beforeTimeline]). */
    private var beforeDrive: CameraCommand? = null

    /** From the next trip on. */
    fun setRecordDrives(on: Boolean) = c.settings.update { it.copy(recordDrives = on) }

    fun openDrives() {
        push(Panel.DRIVES)
        loadDrives()
    }

    private fun loadDrives() {
        viewModelScope.launch {
            val drives = withContext(Dispatchers.IO) { c.drives.list() }
            _ui.update { if (Panel.DRIVES in it.stack) it.copy(drives = drives) else it }
        }
    }

    fun openDrive(summary: DriveSummary) {
        beforeDrive = viewNow()
        _ui.update { it.copy(drive = DriveUi(summary)) }
        push(Panel.DRIVE)
        driveJob?.cancel()
        driveJob = viewModelScope.launch {
            val comparison = withContext(Dispatchers.IO) {
                try {
                    compareDrive(summary.id, c.drives.read(summary.id))
                } catch (e: java.io.IOException) {
                    android.util.Log.w("OpenWebMap", "drive not readable", e)
                    null
                }
            }
            _ui.update { it.copy(drive = it.drive?.copy(load = if (comparison == null) Load.ERROR else Load.DONE, comparison = comparison)) }
            if (comparison == null) return@launch
            setSketch("drive", driveSketch(comparison))
            _camera.trySend(CameraCommand.Fit(bboxOf(comparison.planned + comparison.driven)))
        }
    }

    private fun leaveDrive() {
        driveJob?.cancel()
        setSketch("drive", emptyList())
        beforeDrive?.let { _camera.trySend(it) }
        beforeDrive = null
    }

    fun deleteDrive() {
        val id = _ui.value.drive?.summary?.id ?: return
        back()
        viewModelScope.launch {
            withContext(Dispatchers.IO) { c.drives.delete(id) }
            loadDrives()
        }
    }

    fun deleteDrives() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { c.drives.deleteAll() }
            loadDrives()
        }
    }

    /** The recording as it is. Blocking: call it off the main thread. */
    fun exportDrive(id: String, out: java.io.OutputStream) {
        c.drives.file(id).inputStream().use { it.copyTo(out) }
    }

    /**
     * Each question for the list (the panel's, a download's) is numbered when it is asked; the
     * list shown is of the latest question answered so far: an earlier question's late answer
     * is not shown over it, whichever was asked for what.
     */
    private var offlineListAsked = 0
    private var offlineListShown = 0

    /** The server whose list is on the screen. */
    private var offlineListServer: String? = null

    // what the server offers, once at start: a region where the map is can be offered on it
    // (after the properties above: initialised in the order they are written)
    init {
        loadOfflineRegions()
    }

    /**
     * Shows the answer to question `asked` (of `server`), unless a later question's answer is
     * shown already. No answer: the error, and the list there was of that server stays (a
     * begun download keeps its "Continue"; the download reads the list again anyway).
     */
    private fun showOfflineList(asked: Int, list: List<OfflineRegion>?, server: String) {
        if (asked < offlineListShown) return
        offlineListShown = asked
        val shown = list ?: _ui.value.offlineAvailable.takeIf { offlineListServer == server }
        if (list != null) offlineListServer = server else if (shown == null) offlineListServer = null
        _ui.update { it.copy(offlineAvailable = shown, offlineLoad = if (list == null) Load.ERROR else Load.DONE) }
        refreshOffer()
    }

    fun loadOfflineRegions() {
        val asked = ++offlineListAsked
        val server = c.settings.serverUrl
        // another server's list is none of this one's (not even while this one's loads)
        _ui.update { it.copy(offlineLoad = Load.LOADING, offlineAvailable = it.offlineAvailable.takeIf { offlineListServer == server }) }
        viewModelScope.launch { showOfflineList(asked, c.offline.available(), server) }
    }

    fun setOfflineMode(on: Boolean) = c.settings.update { it.copy(offline = on) }
    fun setRegionWifiOnly(on: Boolean) = c.settings.update { it.copy(regionWifiOnly = on) }

    fun setRegionUpdates(on: Boolean) = c.settings.update { it.copy(autoUpdateRegions = on) }

    /**
     * Downloads a region: the build the server has now, whatever the list on the screen says
     * (it may have been built anew since the list was read; a build's files are its own).
     */
    fun downloadRegion(region: OfflineRegion) = downloadRegions(listOf(region))

    fun downloadRegions(regions: List<OfflineRegion>) {
        val asked = ++offlineListAsked
        val server = c.settings.serverUrl
        c.offline.startNewest(regions) { list -> viewModelScope.launch { showOfflineList(asked, list, server) } }
    }

    fun cancelDownload() = c.offline.cancel()
    fun removeQueued(id: String) = c.offline.removeQueued(id)
    fun cancelDownloads() = c.offline.cancelAll()
    suspend fun renameOfflineMap(region: OfflineRegion, name: String): Boolean =
        if (region.isArea) c.routeAreas.rename(region, name) else c.offline.rename(region.id, name)

    fun deleteRegion(id: String) {
        c.offline.delete(id)
    }

    /** Throws away what was begun of a download; a region that is on the phone stays. */
    fun discardDownload(id: String, elsewhere: Boolean = false) = c.offline.discard(id, elsewhere)

    // ---- stops on the way -----------------------------------------------------------------

    /** Searches for a stop: a new one after the others, or another place for stop `index`. */
    fun pickStop(index: Int? = null) {
        _ui.update { it.copy(viaIndex = index) }
        openSearch(SearchTarget.VIA)
    }

    fun removeStop(index: Int) {
        if (index !in _ui.value.via.indices) return
        _ui.update { it.copy(via = it.via.filterIndexed { i, _ -> i != index }) }
        loadRoutes()
    }

    /** How long to stay at stop `index`, and its times (null: it is only passed). */
    fun setVisit(index: Int, visit: Visit?) {
        val s = _ui.value
        if (index !in s.via.indices || s.via[index].visit == visit) return
        // (an order being looked up is of the trip before)
        optimizeJob?.cancel()
        _ui.update { it.copy(via = it.via.mapIndexed { i, stop -> if (i == index) stop.copy(visit = visit) else stop }, optimizeLoad = Load.IDLE) }
        // the walk and the ride take as long whenever they go, and a time to be there by moves a
        // departure only on the way to an arrival: nothing to ask the router
        fun asked(v: Visit?) = if (s.arriveBy) v ?: Visit() else (v ?: Visit()).copy(arriveBy = null)
        if (!prefs.value.transit && prefs.value.mode == TravelMode.CAR && asked(visit) != asked(s.via[index].visit)) loadRoutes(keepShown = true)
    }

    /**
     * Moves a point of the trip (0: the start, then the stops, last: the destination) to
     * another place in it: dragged, or "Move up / Move down". "My location" stays the start
     * ([reorderWaypoints]). False when nothing moved.
     */
    fun reorderWaypoint(index: Int, to: Int): Boolean {
        val s = _ui.value
        val moved = reorderWaypoints(s.from, s.via, s.to, index, to) ?: return false
        _ui.update { it.copy(from = moved.from, via = moved.via, to = moved.to) }
        // the same places in another order: the routes stay, dimmed, until the new ones are there
        // (the panel and its Start don't fold away and come back right after the drop)
        loadRoutes(keepShown = true)
        return true
    }

    /**
     * Puts the stops in between in the order that is quickest to drive (start and destination
     * stay): Valhalla's optimized_route (web: DirectionsPanel.tsx `OptimizeStops`).
     */
    fun optimizeStops() {
        val s = _ui.value
        if (s.via.size < 2 || prefs.value.transit || s.optimizeLoad == Load.LOADING) return
        fun UiState.points(): List<LngLat>? {
            val start = from?.lngLat ?: routesFrom ?: route?.shape?.firstOrNull() ?: return null
            val end = to?.lngLat ?: return null
            return listOf(start) + via.map { it.lngLat } + end
        }
        val points = s.points() ?: return
        _ui.update { it.copy(optimizeLoad = Load.LOADING) }
        optimizeJob = viewModelScope.launch {
            val order = try {
                c.router.optimizeStopOrder(points, prefs.value.mode, routing)
            } catch (_: RoutingException) {
                null
            }
            // A new route request or visit edit cancels this job, even if the stops are the same.
            ensureActive()
            // A pending location fix can also move an endpoint while the router works.
            val trip = _ui.value
            if (trip.points() != points) {
                _ui.update { it.copy(optimizeLoad = Load.IDLE) }
                return@launch
            }
            // (start and destination stay where they are, or the answer is no use)
            if (order == null || order.first() != 0 || order.last() != order.lastIndex) {
                _ui.update { it.copy(optimizeLoad = Load.ERROR) }
                return@launch
            }
            // Reorder the current stops to keep any new charging estimates.
            val current = trip.via
            val via = order.drop(1).dropLast(1).map { current[it - 1] }
            _ui.update { it.copy(optimizeLoad = Load.IDLE, via = via) }
            if (via != current) loadRoutes(keepShown = true)
        }
    }

    // ---- public transport -----------------------------------------------------------------

    /** Reuse the exact endpoints of the preview, including its fix for "Your location". */
    fun showRentals() {
        val s = _ui.value
        val server = s.routeServer ?: return
        val start = (if (s.transit != null) transitFrom else s.routesFrom) ?: return
        val to = s.to ?: return
        rentalJob?.cancel()
        _ui.update { it.copy(rentals = null, rentalLoad = Load.LOADING) }
        push(Panel.RENTALS)
        rentalJob = viewModelScope.launch {
            try {
                val rides = c.computeForServer(server) { c.transit.directRentals(start, to.lngLat) }
                _ui.update { it.copy(rentals = rides, rentalLoad = Load.DONE) }
                if (_ui.value.besideCard.panel == Panel.RENTALS) fitTransit()
            } catch (e: TransitException) {
                _ui.update { it.copy(rentalLoad = if (e.noRoute) Load.DONE else Load.ERROR) }
            }
        }
    }

    fun showItinerary(itinerary: TransitItinerary) {
        _ui.update { it.copy(itinerary = itinerary) }
        push(Panel.TRANSIT_TRIP)
        fitLegs(itinerary)
    }

    /** The trip by public transport somebody is on (nav/TripFollower.kt). */
    val following get() = c.following.state

    /** Sets out on a connection. Null while it can't be followed: the trial is off, or no vehicle is in it. */
    fun followable(itinerary: TransitItinerary): (() -> Unit)? {
        val s = _ui.value
        val server = s.routeServer ?: return null
        val from = transitFrom ?: return null
        val to = s.to ?: return null
        if (!prefs.value.chances || Panel.RENTALS in s.stack || !canFollow(itinerary)) return null
        return {
            val query = transitQuery(from, to.lngLat, s, routing).copy(longWalk = itinerary.longWalk)
            c.following.start(itinerary, c.transit.paramsOf(query), server)
            TripService.start(getApplication())
            openFollowing()
        }
    }

    /** From the trip, the home screen or the notification. */
    fun openFollowing() {
        val trip = c.following.state.value ?: return
        if (_ui.value.panel != Panel.FOLLOWING) push(Panel.FOLLOWING)
        fitLegs(trip.shown)
    }

    fun takeWay(way: TransitItinerary) {
        c.following.take(way)
        fitLegs(way)
    }

    fun sayAboutRide(said: Said?) = c.following.say(said)

    fun endFollowing() {
        c.following.stop()
        val s = _ui.value
        if (s.panel == Panel.FOLLOWING) back()
        // (the card of a place beside it stays)
        else if (s.besideCard.panel == Panel.FOLLOWING) _ui.update { it.copy(stack = it.stack - Panel.FOLLOWING) }
    }

    private fun fitLegs(trip: TransitItinerary) {
        val shape = trip.legs.flatMap { it.shape }
        if (shape.size >= 2) _camera.trySend(CameraCommand.Fit(bboxOf(shape)))
    }

    private fun fitTransit() {
        // what the map shows: the first connection, or the walk when there is none
        val s = _ui.value
        val shape = (s.defaultTrip?.legs?.flatMap { it.shape } ?: s.route?.shape) ?: return
        if (shape.size >= 2) _camera.trySend(CameraCommand.Fit(bboxOf(shape)))
    }

    /** Earlier (or later) connections than the ones on the screen. */
    fun moreTransit(earlier: Boolean) {
        transitPages.launch { loadPage(earlier, second = false) }
    }

    /** The same for the second list. */
    fun moreShared(earlier: Boolean) {
        transitPages.launch { loadPage(earlier, second = true) }
    }

    /** The one before it: pages of the second list come one after the other. */
    private var followed: Job? = null

    /**
     * While the second list is empty it has no buttons of its own: it
     * follows the first one, page by page, once its own first answer is there (web: transit/pages.ts).
     */
    private fun followWithSharing(earlier: Boolean) {
        val before = followed
        followed = transitPages.launch {
            before?.join()
            val sharing = _ui.map { it.transitSearch?.sharing }.first { it?.load != SharingLoad.LOADING }
            if (sharing?.load == SharingLoad.READY && sharing.plan.itineraries.isEmpty()) loadPage(earlier, second = true)
        }
    }

    private fun updateSharing(change: (SharedTrips) -> SharedTrips) = _ui.update {
        val search = it.transitSearch
        val sharing = search?.sharing ?: return@update it
        it.copy(transitSearch = search.copy(sharing = change(sharing)))
    }

    /** To the second list; `from`: how far the panel is scrolled past the line above the first one. */
    fun showShared(from: Int) = updateSharing { it.copy(from = from) }

    /** Only replace the requested list. On failure keep both its trips and its cursor for a retry. */
    private suspend fun loadPage(earlier: Boolean, second: Boolean) {
        val s = _ui.value
        val search = s.transitSearch ?: return
        val busy = if (second) search.sharing?.page?.status == PageStatus.LOADING else s.transitPaging
        if (busy) return
        val shown = (if (second) search.sharing?.plan else search.plan) ?: return
        val cursor = shown.cursor(earlier) ?: return
        val server = s.routeServer ?: return
        val query = transitQuery(transitFrom ?: return, s.to?.lngLat ?: return, s, routing, cursor)
        // (the plan on the screen by then: how sure its arrivals are may have come meanwhile)
        fun show(status: PageStatus?, change: (TransitPlan) -> TransitPlan = { it }) {
            val page = status?.let { TransitPage(earlier, it) }
            if (second) updateSharing { it.copy(page = page, plan = change(it.plan)) }
            else _ui.update { it.copy(transitSearch = it.transitSearch?.let { now -> now.copy(page = page, plan = change(now.plan)) }) }
        }
        show(PageStatus.LOADING)
        val answer = try {
            val sharing = search.sharing
            c.computeForServer(server) { c.transit.plan(if (sharing == null) query else query.copy(sharing = second != sharing.rentalsFirst)) }
        } catch (e: TransitException) {
            return show(when {
                e.noRoute -> PageStatus.EMPTY
                e.busy -> PageStatus.BUSY
                e.tooManyRequests -> PageStatus.TOO_MANY
                else -> PageStatus.ERROR
            })
        }
        // The other list may have grown while this page was on its way.
        val found = _ui.value.transitSearch?.forList(answer, second) ?: return
        val isEmpty = shown.withPage(found, earlier).itineraries.size == shown.itineraries.size
        show(if (isEmpty) PageStatus.EMPTY else null) { it.withPage(found, earlier) }
        loadChances(found)
        if (!second && search.sharing != null) followWithSharing(earlier)
    }

    private fun transitQuery(start: LngLat, to: LngLat, s: UiState, options: RouteOptions, cursor: String? = null, quick: Boolean = false) =
        TransitQuery(
            start, to, s.tripTime, s.arriveBy, cursor, wheelchair = options.wheelchair, sharing = options.sharing,
            regionalOnly = options.regionalOnly, bike = options.bikeOnBoard, parkRide = options.parkRide,
            filters = options.transitFilters, quick = quick, missedChanges = !quick, chances = !quick && prefs.value.chances,
        )

    /** The requested start (position or chosen place), even when there was no connection. */
    private var transitFrom: LngLat? = null

    /** MOTIS ignores any intermediate stops left over from driving. */
    fun transitEndpoints(): List<LngLat> = listOfNotNull(transitFrom, _ui.value.to?.lngLat)

    /** The router was asked first: this only says why it has no way. */
    private fun noRoute(outside: OutsideRegion?) = if (outside != null) RouteLoad.OUTSIDE_REGION else RouteLoad.NO_ROUTE

    /** How sure the arrivals are, once the connections of [plan] are on the screen, in either list: nobody waits for that. */
    private fun loadChances(plan: TransitPlan) {
        val asked = plan.chances ?: return
        val server = _ui.value.routeServer ?: return
        viewModelScope.launch {
            val trips = try {
                c.computeForServer(server) { c.transit.chances(asked) }
            } catch (_: TransitException) {
                emptyMap() // (the connections are as useful as before)
            }
            val before = _ui.value.defaultTrip?.id
            _ui.update {
                val search = it.transitSearch ?: return@update it
                val now = search.withChances(asked, trips)
                // (the open one stays open)
                val open = it.itinerary?.let { trip -> (now.plan.itineraries + now.sharing?.plan?.itineraries.orEmpty()).find { i -> i.id == trip.id } ?: trip }
                it.copy(transitSearch = now, itinerary = open)
            }
            // the map shows the connection suggested now, if it still shows the connections
            val s = _ui.value
            if (s.besideCard.panel == Panel.DIRECTIONS && s.itinerary == null && s.defaultTrip?.id != before) fitTransit()
        }
    }

    private suspend fun loadTransit(start: LngLat, to: Place, s: UiState, options: RouteOptions, server: String) {
        transitFrom = start
        val asked = now()
        var listed = false
        var early = false
        fun show(answer: TransitPlan, sharing: SharedTrips? = null, isEarly: Boolean = false) {
            val before = _ui.value.takeIf { early }
            val (plan, opened) = before?.itinerary?.let(answer::keeping) ?: (answer to null)
            val found = plan.itineraries.isNotEmpty() || plan.walk != null
            val quickest = quickestS(plan)
            val outside = if (found) null else outsideRegion(transitEndpoints())
            _ui.update {
                it.copy(
                    transitSearch = TransitSearch(plan, s.tripTime ?: asked, s.arriveBy, prefs.value.fewerTransfers, prefs.value.preferredModes, foundAt = asked, sharing = sharing,
                        // (the whole plan is still to come: nothing to page from yet)
                        page = if (isEarly) TransitPage(earlier = false, PageStatus.LOADING) else null),
                    itinerary = opened ?: it.itinerary,
                    routeServer = server, routeLoad = if (found) RouteLoad.READY else noRoute(outside), outsideCountry = outside?.country,
                    modeTimes = if (quickest != null) it.modeTimes + (TRANSIT_TAB to ModeTime(quickest)) else if (!found) it.modeTimes + (TRANSIT_TAB to null) else it.modeTimes,
                )
            }
            early = isEarly
            // (after the first trips the map moves only if another one is suggested, and none is open)
            val s = _ui.value
            if (found && (before == null || opened == null && s.defaultTrip?.id != before.defaultTrip?.id)) fitTransit()
            loadChances(plan)
        }
        try {
            val plan = c.computeForServer(server) {
                val query = transitQuery(start, to.lngLat, s, options)
                c.transit.planInSteps(
                    query,
                    onEarly = { first ->
                        withContext(Dispatchers.Main.immediate) {
                            c.ensureServer(server)
                            show(first, if (query.asksForSharing) SharedTrips() else null, isEarly = true)
                        }
                    },
                ) { first ->
                    withContext(Dispatchers.Main.immediate) {
                        c.ensureServer(server)
                        show(first, SharedTrips(rentalsFirst = first.itineraries.any { it.usesSharing }))
                        listed = true
                    }
                }
            }
            if (!listed) return show(plan)
            // the trips on the screen stay as they are, and so does the map
            val shared = _ui.value.transitSearch?.forList(plan, second = true) ?: return
            updateSharing { it.copy(load = SharingLoad.READY, plan = shared) }
            loadChances(shared)
            val quickest = quickestS(shared) ?: return
            _ui.update {
                val best = minOf(quickest, it.modeTimes[TRANSIT_TAB]?.seconds ?: quickest)
                it.copy(modeTimes = it.modeTimes + (TRANSIT_TAB to ModeTime(best)))
            }
        } catch (e: TransitException) {
            // Either answer is useful on its own.
            if (listed) return updateSharing { it.copy(load = SharingLoad.ERROR) }
            val outside = if (e.noRoute) outsideRegion(transitEndpoints()) else null
            val load = if (e.noRoute) noRoute(outside) else if (e.busy) RouteLoad.BUSY else RouteLoad.ERROR
            _ui.update { it.copy(transitSearch = null, routeLoad = load, tooManyRequests = e.tooManyRequests, outsideCountry = outside?.country, modeTimes = it.modeTimes + (TRANSIT_TAB to null)) }
        }
    }

    // RoutingHttp still asks the server without a downloaded graph covering this trip.
    private fun activePhoneGraphs(points: List<LngLat>) =
        if (c.offlineActive) regionsFor(c.offlineAll(), points).map { it.files } else emptyList()

    private fun ModeTimeTrip.routerChanged() = phoneGraphs != activePhoneGraphs(points)

    private fun clearModeTimes() {
        modeTimesJob?.cancel()
        _ui.update { it.copy(modeTimes = emptyMap(), modeTimesFor = null) }
    }

    /**
     * The other modes' times on the tabs (web: DirectionsPanel.tsx `useModeDurations`): asked
     * again when the trip changes, kept when only the mode does.
     */
    private fun loadModeTimes(points: List<LngLat>, s: UiState, current: String, options: RouteOptions, server: String) {
        // along a GPX track the other modes' times would be for the direct route
        if (s.activeTrack != null && current != TRANSIT_TAB) {
            clearModeTimes()
            return
        }
        val planned = s.tripTime?.let { PlannedTime(it, s.arriveBy) }
        val key = ModeTimeTrip(points, options, planned, server, activePhoneGraphs(points))
        if (key == _ui.value.modeTimesFor && modeTimesJob?.isCancelled != true) return
        modeTimesJob?.cancel()
        _ui.update { it.copy(modeTimes = emptyMap(), modeTimesFor = key) }
        // A tab selected meanwhile may have its full result already, including "no route".
        suspend fun show(tab: String, time: ModeTime?) = withContext(Dispatchers.Main.immediate) {
            c.ensureServer(server)
            if (key.routerChanged()) return@withContext
            _ui.update {
                if (it.modeTimesFor != key || tab in it.modeTimes) it
                else it.copy(modeTimes = it.modeTimes + (tab to time))
            }
        }
        // A long ride takes much longer to find than the drive. Only pay for the
        // extra bytes with a fixed start: even a stationary phone gets new GPS
        // coordinates between taps, and directions must start from the latest fix.
        val comparison = modeComparison
        val bike = if (comparison != null && current == TravelMode.CAR.name && s.from?.isMyLocation == false &&
            distanceM(points.first(), points.last()) >= 20_000
        ) {
            BikeTab(android.os.SystemClock.elapsedRealtime()).also { comparison.bike = it }
        } else null
        modeTimesJob = viewModelScope.launch {
            // The phone's routing engine can only serve one trip at a time. Never put
            // an estimate for another tab ahead of the selected route in its queue.
            if (c.offlineActive && current != TRANSIT_TAB) {
                _ui.first { it.routeLoad != RouteLoad.LOADING && it.routeLoad != RouteLoad.LOCATING }
            } else yield()
            if (key.routerChanged()) throw CancellationException("Routing source changed")
            launch {
                val skip = TravelMode.entries.firstOrNull { it.name == current }
                val keep = bike?.takeIf { c.routingHttp.onlineWithoutFallback(points) && c.connectivity.allowsFullRide() }
                c.computeForServer(server) {
                    c.router.modeDurations(points, options, skip, planned, bikeTab = keep) { mode, time -> show(mode.name, time) }
                }
            }
            if (current != TRANSIT_TAB) launch {
                // the quickest connection of the next half hour
                val quickest = try {
                    val query = transitQuery(points.first(), points.last(), s, options, quick = true)
                    c.computeForServer(server) { quickestS(c.transit.plan(query)) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                show(TRANSIT_TAB, quickest?.let { ModeTime(it) })
            }
        }
    }

    /** Keep the card, pinned time and charging plan on the same route as details arrive. */
    private fun UiState.withRouteDetails(shown: List<Route>): UiState =
        copy(routes = shown, ev = ev?.copy(route = shown[selectedRoute]))

    suspend fun compareAlternative(routes: List<Route>, index: Int, server: String) {
        if (c.offlineActive) return
        val options = routing
        val baseline = c.computeForServer(server) { c.router.alternativeWithoutTrafficS(routes, index, options) } ?: return
        _ui.update { ui ->
            val route = ui.routes.getOrNull(index) ?: return@update ui
            if (ui.routeServer != server || route.shape !== routes[index].shape) return@update ui
            ui.withRouteDetails(ui.routes.toMutableList().apply { this[index] = route.copy(baselineTimeS = baseline) })
        }
    }

    fun selectRoute(index: Int) {
        if (index !in _ui.value.routes.indices) return
        if (keepsRoutesShown(_ui.value.routeLoad, _ui.value.routes.size, prefs.value.transit)) return
        // another route: what was found along the old one is not along this one
        alongJob?.cancel()
        _ui.update { it.copy(selectedRoute = index, incidents = emptyList(), along = null) }
        loadIncidents()
        planEv()
    }

    // ---- an electric car's charging stops ------------------------------------------------------

    private var evJob: Job? = null

    /**
     * Fast chargers to stop at when the range of the electric car doesn't cover the selected
     * route; charging stations already among the stops count as charging there (web:
     * EvStops.tsx, directions/ev.ts).
     */
    private fun planEv() {
        evJob?.cancel()
        val s = _ui.value
        val route = s.route
        val options = routing
        if (route == null || prefs.value.transit || route.mode != TravelMode.CAR || !options.electric) {
            _ui.update { it.copy(ev = null) }
            return
        }
        val battery = options.battery
        val server = s.routeServer
        val before = s.ev?.takeIf { it.route.shape === route.shape }
        fun show(plan: EvPlan) = _ui.update {
            val current = it.route
            if (current == null || current.shape !== route.shape) return@update it
            // Keep the accepted estimate until the new route has its heights and weather.
            // Start can take these minutes into guidance while those requests are pending.
            val via = if (!plan.ready && before == null) it.via
                else it.via.withChargingMinutes(plan.charged, plan.trip.use, battery)
            it.copy(ev = plan.copy(route = current), via = via)
        }
        if (before == null) _ui.update { it.copy(ev = null) }
        evJob = viewModelScope.launch {
            // A battery edit can update the clock immediately, even when the station feed is down.
            val charged = before?.charged ?: withContext(c.compute) { chargingPlaces(route, s.via) }
            fun planFor(trip: TripUse, ready: Boolean) =
                EvPlan(route, trip, needed = !trip.use.coveredBy(battery), ready = ready, charged = charged)
            val trip = before?.trip ?: withContext(c.compute) { TripUse(route) }
            var plan = planFor(trip, ready = before?.ready == true || server == null)
            show(if (plan.ready && !plan.needed) plan.copy(load = Load.DONE) else if (server == null) plan.copy(load = Load.ERROR) else plan)
            if (server == null) return@launch
            if (!plan.ready) {
                val warmth = async { c.computeForServer(server) { warmthAlong(route, route.departAt ?: System.currentTimeMillis(), c.placeInfo::forecast) } }
                val heights = roadBreakdown(route, server)?.heights.orEmpty()
                val met = warmth.await()
                plan = planFor(withContext(c.compute) { TripUse(route, heights, met) }, ready = true)
                show(if (plan.needed) plan else plan.copy(load = Load.DONE))
            }
            if (!plan.needed) return@launch
            val found = try {
                c.computeForServer(server) {
                    val stops = planChargingStops(c.charging, route.shape, plan.trip.use, battery, charged.map { it.alongM }, server)
                    plan.copy(load = Load.DONE, stops = stops)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ChargersUnavailableException) {
                plan.copy(load = Load.ERROR)
            } catch (_: Exception) {
                plan.copy(load = Load.DONE)
            }
            show(found)
        }
    }

    /** The suggested charging stops become stops of the trip, in the order they come (the destination stays last). */
    fun addEvStops() {
        val s = _ui.value
        val plan = s.ev ?: return
        val route = s.route ?: return
        val stops = plan.stops.orEmpty()
        if (plan.route !== route || stops.isEmpty() || s.via.size + stops.size > MAX_STOPS) return
        // Keep the minutes shown with the suggestion, before the route changes to visit the chargers.
        val minutes = chargePlan(stops, plan.trip.use, routing.battery, plan.charged).minutes
        val fallback = getApplication<Application>().getString(org.openwebmap.app.R.string.charging)
        val chargers = stops.mapIndexed { i, stop -> stop.alongM to stop.waypoint(fallback, minutes[i]) }
        val via = (s.via.map { alongOf(route.shape, it.lngLat) to it } + chargers).sortedBy { it.first }.map { it.second }
        _ui.update { it.copy(via = via, ev = null) }
        loadRoutes()
    }

    // ---- search along the route ---------------------------------------------------------------

    private var alongJob: Job? = null

    /** Places of `category` along the selected route; the same kind again (or null) closes the list. */
    fun searchAlong(category: Category?) =
        startAlong(if (category == null || _ui.value.along?.category == category) null else AlongSearch(category))

    /** A chain, a name or a kind of place typed ("Lidl", "Tankstelle"); nothing closes the list. */
    fun searchAlong(text: String) = startAlong(if (text.isBlank()) null else AlongSearch(null, text.trim()))

    fun retryAlong() = startAlong(_ui.value.along?.let { AlongSearch(it.category, it.text) })

    private fun startAlong(search: AlongSearch?) {
        alongJob?.cancel()
        val state = _ui.value
        val route = state.route
        _ui.update { it.copy(along = search.takeIf { route != null }) }
        if (search == null || route == null) return
        val server = c.settings.serverUrl
        val options = routing
        fun show(change: (AlongSearch) -> AlongSearch) = _ui.update {
            val along = it.along
            if (along == null || along.category != search.category || along.text != search.text || it.route?.shape !== route.shape) it
            else it.copy(along = change(along))
        }
        alongJob = viewModelScope.launch {
            try {
                val found = c.computeForServer(server) {
                    val query = search.category?.let { AlongQuery(it.osmTags) }
                        ?: alongQuery(search.text.orEmpty(), c.strings.language)
                    searchAlongRoute(
                        c.geocoder, route.shape, query,
                        charging = c.alongCharging(getApplication<Application>().getString(R.string.charging)),
                        facilitiesHttp = if (c.offlineActive || c.searchHttp.answersOnPhone()) null else c.http,
                    )
                }
                show { it.copy(load = Load.DONE, places = found.places, total = found.total, complete = found.complete) }
                // (the phone's own router has no answer to this)
                if (route.onPhone) return@launch
                c.computeForServer(server) {
                    findDetours(c.router, route, found.places, options, alternative = state.selectedRoute != 0) { id, seconds ->
                        show { it.copy(detours = it.detours + (id to seconds)) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                show { if (it.load == Load.LOADING) it.copy(load = Load.ERROR, tooManyRequests = e.tooManyRequests) else it }
            }
        }
    }

    /** Adds a place found along the route as a stop, where it comes along the route (web: `insertIndex`). */
    fun addAlongStop(found: AlongPlace) = addStop(found.place, found.alongM)

    /** Adds the place whose card is open over the trip as a stop, and goes back to the trip. */
    fun addCardStop(place: Place) {
        if (!_ui.value.overTrip) return
        designJob?.cancel()
        stopPlaceLoading()
        _ui.update {
            // (the steps under the card are the old route's)
            val stack = it.stack.filterNot { p -> p == Panel.PLACE || p == Panel.STEPS }
            it.copy(stack = stack, place = null, placeExtras = PlaceExtras(), tourDesign = null, directory = null, collapsed = false)
        }
        addStop(place, _ui.value.route?.let { snapToLine(it.shape, place.lngLat) }?.alongM)
    }

    /** `alongM`: where along the route the stop comes; null (no route yet): the last stop. */
    private fun addStop(place: Place, alongM: Double?) {
        val s = _ui.value
        val to = s.to ?: return
        if (s.via.size >= MAX_STOPS) return
        val route = s.route
        val at = if (route == null || alongM == null) s.via.size + 1 else {
            val start = s.routesFrom ?: s.from?.lngLat ?: route.shape.first()
            insertIndex(route.shape, listOf(start) + s.via.map { it.lngLat } + to.lngLat, alongM)
        }
        alongJob?.cancel()
        _ui.update { it.copy(via = it.via.toMutableList().apply { add((at - 1).coerceIn(0, size), place) }, along = null) }
        loadRoutes()
    }

    fun showSteps() = push(Panel.STEPS)

    /** One request at a time for the same trip. Give Steps each answer before asking for the next. */
    suspend fun laterDepartures(
        server: String, options: RouteOptions, departures: List<Long>, nearby: List<Int>, onEstimate: (Long, DepartureEstimate) -> Unit,
    ) {
        val points = tripPoints()
        val waitsS = staysS(_ui.value.visits(prefs.value))
        for (at in departures) {
            val estimate = c.computeForServer(server) { c.router.departureDuration(points, options, at, nearby, waitsS) }
            onEstimate(at, estimate)
        }
    }

    /**
     * One open comparison on the main thread. Keep at most the walk and the ride,
     * including the bounds already computed on the worker. Switching never renews them.
     */
    private class ModeComparison(val points: List<LngLat>, val options: RouteOptions, val locale: String, val server: String) {
        class Plan(val routes: List<Route>, val bounds: BBox, val requestedAt: Long)
        val plans = mutableMapOf<TravelMode, Plan>()
        var bike: BikeTab? = null

        private fun recent(requestedAt: Long, now: Long) = now - requestedAt in 0L until 30_000L

        // The first tap consumes the offer even when the estimate is still pending.
        fun takeBike(now: Long): BikeTab? = bike.also { bike = null }?.takeIf { it.ready && recent(it.requestedAt, now) }

        fun recent(mode: TravelMode, now: Long): Plan? {
            plans.values.removeAll { !recent(it.requestedAt, now) }
            return plans[mode]
        }
    }

    /**
     * Looks for routes (or, in the public transport tab, connections) for what the directions
     * panel holds. `keepShown`: the routes on the screen stay there, dimmed, until the new
     * ones arrive (a changed option must not empty the panel for a moment).
     */
    fun loadRoutes(keepShown: Boolean = false, refreshLocation: Boolean = false) {
        // Only switching tabs continues the comparison. A retry, an edit or a refresh
        // starts over even if the resulting coordinates and options are identical.
        modeComparison = null
        requestRoutes(keepShown, refreshLocation)
    }

    private fun requestRoutes(keepShown: Boolean = false, refreshLocation: Boolean = false, junctionRoute: Route? = null) {
        roadTraces.clear()
        val s = _ui.value
        if (s.meeting?.load == Load.LOADING && s.meetingShown(prefs.value) == null) {
            meetingJob?.cancel()
            _ui.update { it.copy(meeting = null) }
        }
        val destination = s.to ?: return
        val server = c.settings.serverUrl
        routeJob?.cancel()
        optimizeJob?.cancel()
        transitPages.coroutineContext.cancelChildren()
        incidentsJob?.cancel()
        warningsJob?.cancel()
        alongJob?.cancel()
        evJob?.cancel()
        val transit = prefs.value.transit
        val mode = prefs.value.mode
        val options = routing
        val invalidTruck = !transit && mode == TravelMode.CAR && options.invalidTruck
        _ui.update {
            // what was found along the routes of before is not along the new ones
            if (keepShown && !transit && !invalidTruck && it.routes.isNotEmpty()) {
                it.copy(routeLoad = RouteLoad.LOADING, along = null, optimizeLoad = Load.IDLE, ev = null)
            } else it.copy(
                routes = emptyList(), selectedRoute = 0, routeLoad = if (invalidTruck) RouteLoad.IDLE else RouteLoad.LOADING,
                incidents = emptyList(), along = null,
                optimizeLoad = Load.IDLE, ev = null,
                transitSearch = null, itinerary = null,
            )
        }
        if (invalidTruck) {
            clearModeTimes()
            return
        }
        routeJob = viewModelScope.launch {
            // "Your location" is a null start, or a place after swapping the ends or planning
            // a loop. Refresh both ends from one fix. Without one, reuse this trip's position.
            val here = if (refreshLocation && (s.from == null || s.from.isMyLocation || destination.isMyLocation)) {
                _ui.update { it.copy(routeLoad = RouteLoad.LOCATING) }
                c.location.awaitFreshFix()?.lngLat
            } else null
            val to = if (here != null && destination.isMyLocation) destination.copy(lngLat = here) else destination
            val from = if (here != null && s.from?.isMyLocation == true) s.from.copy(lngLat = here) else s.from
            if (from != s.from || to != destination) _ui.update { it.copy(from = from, to = to) }
            val previous = if (refreshLocation && s.routeLoad == RouteLoad.READY) {
                if (transit) transitFrom else s.routesFrom
            } else null
            val start = from?.lngLat ?: here ?: previous ?: run {
                if (!c.location.hasPermission) null
                else if (!c.location.isEnabled) {
                    // switched off in the system settings: no use waiting a minute for a position
                    _notices.trySend(Notice.LOCATION_OFF)
                    null
                }
                // not from a position of hours ago (the phone was last used at home)
                else c.location.recentFix()?.lngLat ?: run {
                    // a first GPS fix can take a while (a cold start, indoors): say what is
                    // being waited for, and go on by itself when it is there
                    clearModeTimes()
                    _ui.update { it.copy(routeLoad = RouteLoad.LOCATING) }
                    c.location.awaitRecentFix(60_000)?.lngLat
                }
            }
            if (start != null) _ui.update { it.copy(routeLoad = RouteLoad.LOADING) }
            if (start == null) {
                modeComparison = null
                _ui.update { it.copy(routes = emptyList(), incidents = emptyList(), routeLoad = RouteLoad.NO_LOCATION) }
                clearModeTimes()
                if (!c.location.hasPermission) _locationRequests.trySend(Unit)
                return@launch
            }
            val currentMode = if (transit) TRANSIT_TAB else mode.name
            val waypoints = listOf(start) + s.via.map { it.lngLat } + to.lngLat
            c.ensureServer(server)
            val comparison = if (waypoints.size != 2 || s.track != null || s.tripTime != null ||
                nav.value != null || c.routingHttp.prefersPhone()
            ) null else {
                val locale = c.strings.locale
                modeComparison?.takeIf {
                    it.points == waypoints && it.options == options && it.locale == locale && it.server == server
                } ?: ModeComparison(waypoints, options, locale, server)
            }
            modeComparison = comparison
            loadModeTimes(waypoints, s, currentMode, options, server)
            if (transit) {
                loadTransit(start, to, s, options, server)
                return@launch
            }
            val generation = trafficServerGeneration
            fun showRoutes(routes: List<Route>, bounds: BBox, selected: Int = 0) {
                // Don't start follow-up requests for an old route on the new server.
                if (generation != trafficServerGeneration) throw RoutingException("Server changed while routing")
                _ui.update {
                    it.copy(
                        routes = routes, routesFrom = start, routeServer = server, selectedRoute = selected, routeLoad = RouteLoad.READY,
                        incidents = emptyList(), modeTimes = it.modeTimes + (currentMode to routes[selected].modeTime(waypoints)),
                    )
                }
                _camera.trySend(CameraCommand.Fit(bounds))
                loadIncidents()
                planEv()
            }
            try {
                // a car trip planned ahead: the closures scheduled then instead of today's traffic
                val planned = s.tripTime?.takeIf { mode == TravelMode.CAR }?.let { PlannedTime(it, s.arriveBy) }
                val track = s.activeTrack
                if (track != null) {
                    val route = junctionRoute ?: c.computeForServer(server) {
                        if (track.junctions) c.router.junctionRoute(track.points, mode, options)
                        else c.router.trackRoute(track.points, mode, options)
                    }
                    showRoutes(listOf(route), bboxOf(route.shape))
                    return@launch
                }
                val requestedAt = android.os.SystemClock.elapsedRealtime()
                val kept = comparison?.recent(mode, requestedAt)
                if (kept != null) {
                    showRoutes(kept.routes, kept.bounds)
                    return@launch
                }
                fun updateRoutes(routes: List<Route>) {
                    if (generation != trafficServerGeneration) return
                    val lone = _ui.value.routes.size == 1
                    _ui.update {
                        if (it.routes === routes || it.routes.firstOrNull()?.shape !== routes.first().shape) return@update it
                        // Auto can start a different trip over this preview. Finish the labels
                        // of the choices already shown, without adding rows during guidance.
                        val shown = if (nav.value != null) routes.take(it.routes.size) else routes
                        // Keep the selection and work in progress for its exact geometry, even
                        // when the user chose an alternative before the primary labels arrived.
                        // Walking and cycling reuse the exact list cached for the mode tab.
                        if (lone || mode != TravelMode.CAR) return@update it.withRouteDetails(shown)
                        // The explanation of an avoided closure can arrive after a comparison.
                        it.withRouteDetails(shown.mapIndexed { i, route ->
                            val old = it.routes.getOrNull(i)
                            if (i > 0 && old?.baselineTimeS != null && old.shape === route.shape)
                                route.copy(baselineTimeS = old.baselineTimeS)
                            else route
                        })
                    }
                    // Alternatives only follow a lone route, so nobody has chosen between them yet.
                    // Keep a trip already being inspected in Steps or a search along that route.
                    if (mode != TravelMode.CAR || !lone || routes.size < 2 || nav.value != null || _ui.value.routes !== routes) return
                    val fastest = routes.fastestRouteIndex() ?: return
                    _ui.update { it.copy(modeTimes = it.modeTimes + (currentMode to routes[fastest].modeTime(waypoints))) }
                    if (fastest != 0 && _ui.value.besideCard.panel == Panel.DIRECTIONS && _ui.value.along == null) selectRoute(fastest)
                }
                val bike = if (mode == TravelMode.BIKE) comparison?.takeBike(requestedAt) else null
                lateinit var bounds: BBox
                val preview = c.computeForServer(server) {
                    c.router.preview(waypoints, mode, options, planned, previewScope = this@launch, explainClosures = true, findMore = { primary ->
                        c.ensureServer(server)
                        nav.value == null && _ui.value.routes.firstOrNull()?.shape === primary.shape
                    }, awaitShown = ::awaitDrawn, onProgress = { choices ->
                        withContext(Dispatchers.Main.immediate) {
                            c.ensureServer(server)
                            updateRoutes(choices)
                        }
                    }, onReady = { ready ->
                        val selected = if (mode == TravelMode.CAR) ready.fastestRouteIndex() ?: 0 else 0
                        bounds = bboxOf(ready[selected].shape)
                        withContext(Dispatchers.Main.immediate) {
                            c.ensureServer(server)
                            showRoutes(ready, bounds, selected)
                        }
                        c.ensureServer(server)
                    }, bikeTab = bike, visits = s.visits(prefs.value))
                }
                updateRoutes(preview.routes)
                // Keep only a finished choice that is still the one on the screen: every route
                // with its road names, nothing left to look for, no guidance started meanwhile.
                if (preview.reusable && comparison != null && comparison === modeComparison &&
                    generation == trafficServerGeneration && nav.value == null &&
                    _ui.value.routes.firstOrNull()?.shape === preview.routes.first().shape &&
                    comparison.locale == c.strings.locale && !c.routingHttp.prefersPhone()
                ) comparison.plans[mode] = ModeComparison.Plan(preview.routes, bounds, bike?.requestedAt ?: requestedAt)
            } catch (e: RoutingException) {
                modeComparison = null
                // the router has no roads beyond the region: say so rather than "too far"
                val outside = if (e.tooFar || e.noRoute) outsideRegion(waypoints) else null
                _ui.update {
                    it.copy(
                        routes = emptyList(),
                        incidents = emptyList(),
                        modeTimes = it.modeTimes + (currentMode to null),
                        outsideCountry = outside?.country,
                        tooFarM = e.limitM,
                        tooManyRequests = e.tooManyRequests,
                        routeLoad = when {
                            outside != null -> RouteLoad.OUTSIDE_REGION
                            e.tooFar -> RouteLoad.TOO_FAR
                            e.noRoute -> RouteLoad.NO_ROUTE
                            else -> RouteLoad.ERROR
                        },
                    )
                }
            }
        }
    }

    private var warningsJob: Job? = null

    /**
     * Load the first answer with the other details. After that, wake at expiry or at the
     * next poll, only while this panel is showing. Recheck both times on return
     * because a coroutine delay doesn't count time the phone spent asleep.
     */
    private suspend fun watchWarnings(
        panel: Panel, server: String, sample: () -> List<LngLat>, show: (WarningsResponse) -> Unit,
    ) {
        // Sample a long route just once, on the worker with its first request.
        val points by lazy(sample)
        var refreshAt = 0L
        var answer = WarningsResponse(emptyList())
        suspend fun load() {
            val asked = now()
            val found = c.computeForServer(server) { c.placeInfo.warnings(points) }
            refreshAt = asked + WARNINGS_REFRESH_MS
            // A failed refresh loses coverage but does not cancel a warning.
            answer = found ?: WarningsResponse(answer.warnings)
            show(answer)
        }
        load()
        combine(started, ui) { on, s ->
            val visible = on && s.besideCard.panel == panel && (panel != Panel.PLACE || s.directory?.venue?.id != s.place?.id)
            if (visible) s.offline else null
        }.distinctUntilChanged().collectLatest { offline ->
            if (offline == null) return@collectLatest
            while (true) {
                val at = now()
                // Expiries still count offline. Keep the poll due for when the connection returns.
                var next = if (offline) Long.MAX_VALUE else refreshAt
                val current = answer.warnings.filter { warning ->
                    val end = epochMs(warning.expires) ?: return@filter true
                    if (end > at) next = minOf(next, end)
                    end > at
                }
                if (current.size != answer.warnings.size) {
                    answer = answer.copy(warnings = current)
                    show(answer)
                }
                if (next == Long.MAX_VALUE) return@collectLatest
                if (at < next) delay(next - at) else load()
            }
        }
    }

    /** The weather warnings along the selected route (web: DirectionsPanel.tsx, `samplesAlong`). */
    private fun loadRouteWarnings(server: String) {
        warningsJob?.cancel()
        _ui.update { it.copy(routeWarnings = null) }
        val route = _ui.value.route ?: return
        warningsJob = viewModelScope.launch {
            watchWarnings(Panel.DIRECTIONS, server, { samplesAlong(route.shape) }) { found ->
                _ui.update { if (it.route?.shape === route.shape) it.copy(routeWarnings = found) else it }
            }
        }
    }

    private fun loadIncidents() {
        incidentsJob?.cancel()
        val server = _ui.value.routeServer
        if (server == null) {
            _ui.update { it.copy(plannedFailed = it.route?.departAt != null) }
            return
        }
        loadRouteWarnings(server)
        _ui.update { it.copy(planned = emptyList(), plannedFailed = false) }
        val route = _ui.value.route ?: return
        if (!route.mode.motorised) return
        if (route.departAt != null) {
            incidentsJob = viewModelScope.launch {
                val found = try {
                    c.computeForServer(server) { c.traffic.plannedOnRoute(route.shape, route.plannedLegs) }
                } catch (_: ApiException) {
                    null
                }
                ensureActive()
                _ui.update { if (it.route?.shape === route.shape) it.copy(planned = found.orEmpty(), plannedFailed = found == null) else it }
            }
            return
        }
        incidentsJob = viewModelScope.launch {
            try {
                val found = c.computeForServer(server) { c.traffic.eventsOnRoute(route.shape) }
                ensureActive()
                _ui.update { if (it.route?.shape === route.shape) it.copy(incidents = found) else it }
            } catch (_: ApiException) {
                // no list rather than a wrong "none"
            }
        }
    }

    // ---- navigation ---------------------------------------------------------------------------

    /** Starts turn-by-turn navigation on the selected route. */
    fun startNavigation(simulate: Boolean = prefs.value.simulate) {
        val s = _ui.value
        // not a route that is being replaced, nor a connection by train
        if (s.routeLoad != RouteLoad.READY || prefs.value.transit) return
        val route = s.route ?: return
        val to = s.to ?: return
        // from where the route was asked for (the car, maybe in a car park), not from where the
        // router put its first point (the nearest road): the session knows the spot it need not
        // ask again from
        val start = s.from
            ?: Place(id = "my-location", name = c.strings.myLocation, lngLat = s.routesFrom ?: route.shape.first(), isMyLocation = true)
        // Cancel the preview's requests. Keep only the plan, never panels waiting for those requests.
        val options = routing
        home()
        c.recordRecent(to)
        c.navigation.start(
            route = route,
            waypoints = listOf(start) + s.via + to,
            options = options,
            // an alternative chosen on purpose is only left for a route that beats the fastest
            fastestTimeS = s.routes.alternativeBaselineS(s.selectedRoute),
            simulation = if (simulate) Simulation(speedup = c.simulationSpeedup) else null,
            phonePlan = PhonePlan(
                s.from, s.via, to, s.routes, s.selectedRoute, s.routesFrom, s.routeServer,
                s.linkOptions, s.linkFuel, s.tripOnly, s.track, s.tripTime, s.arriveBy, s.outing,
            ),
        )
    }

    fun stopNavigation() {
        val plan = c.navigation.phonePlan
        c.navigation.stop()
        home()
        if (plan == null) return
        val server = plan.routeServer?.takeIf { it == c.settings.serverUrl }
        val route = plan.routes[plan.selectedRoute]
        _ui.update {
            it.copy(
                // Leave room for both ends of the route above the summary and Start.
                stack = listOf(Panel.HOME, Panel.DIRECTIONS), following = false, collapsed = true,
                from = plan.from, via = plan.via, to = plan.to,
                routes = plan.routes, selectedRoute = plan.selectedRoute, routesFrom = plan.routesFrom,
                routeServer = server, routeLoad = RouteLoad.READY,
                linkOptions = plan.linkOptions, linkFuel = plan.linkFuel, tripOnly = plan.tripOnly, track = plan.track,
                tripTime = plan.tripTime, arriveBy = plan.arriveBy, outing = plan.outing,
            )
        }
        // Refresh the details without asking for a new route from the current GPS position.
        if (server != null) {
            val points = tripPoints()
            loadModeTimes(points, _ui.value, route.mode.name, routing, server)
            _ui.update { it.copy(modeTimes = it.modeTimes + (route.mode.name to route.modeTime(points))) }
        }
        loadIncidents()
        planEv()
    }

    fun setVoiceMode(mode: VoiceMode) = c.navigation.setVoiceMode(mode)
    fun answerStop(stop: Place, visited: Boolean) = c.navigation.answerStop(stop, visited)

    fun backToOldRoute() {
        c.navigation.backToOldRoute()
    }

    /** The dialog owns these requests. Closing it cancels them without touching the planner. */
    suspend fun findStops(trip: NavState, query: String, server: String): List<AlongPlace> =
        c.computeForServer(server) {
            namedStopsAhead(c.geocoder, trip.route.shape, checkNotNull(trip.progress).snap.alongM, query, trip.waypoints)
        }

    suspend fun previewStop(found: AlongPlace, route: Route, server: String): StopPreview? =
        withContext(RequestServer(server)) {
            c.ensureServer(server)
            c.navigation.previewStop(found, route)
        }

    fun acceptStop(plan: StopPreview, server: String) =
        server == c.settings.serverUrl && c.navigation.acceptStop(plan)

    // ---- settings -----------------------------------------------------------------------------

    fun setTheme(theme: ThemeChoice) = c.settings.update { it.copy(theme = theme) }
    fun setDistanceUnits(units: DistanceUnits) = c.settings.update { it.copy(distanceUnits = units) }

    fun setAccent(accent: Accent) = c.settings.update { it.copy(accent = accent) }

    fun setDeviceColors(on: Boolean) = c.settings.update { it.copy(deviceColors = on) }

    /** The update check of the APK from GitHub (`AppUpdater`; not in every build). */
    val updates: org.openwebmap.app.update.AppUpdater get() = c.updates
    fun setBaseLayer(layer: BaseLayer) {
        c.settings.update { it.copy(baseLayer = layer) }
        refreshImagery()
    }
    fun setMapLayers(layers: MapLayers) {
        val air = prefs.value.layers.air
        c.settings.update { it.copy(layers = layers.checked()) }
        if (layers.air != air) syncAir()
    }
    fun foldLegend(id: String, folded: Boolean) =
        c.settings.update { it.copy(foldedLegends = if (folded) it.foldedLegends + id else it.foldedLegends - id) }
    fun setSimulate(simulate: Boolean) = c.settings.update { it.copy(simulate = simulate) }
    fun setSharedNavigationRules(shared: Boolean) = c.settings.update { it.copy(sharedNavigationRules = shared) }
    fun setRememberRecent(on: Boolean) = c.settings.update { it.copy(rememberRecent = on) }

    fun setGuidanceVoice(name: String?) = c.settings.update { it.copy(guidanceVoice = name) }
    fun setNavigationNorthUp(on: Boolean) = c.settings.update { it.copy(navigationNorthUp = on) }

    /** Saves the server address if it is one (and says so); false for one that is not. */
    fun setServerUrl(text: String): Boolean {
        // a refused address is shown at the field (ServerField)
        val url = normalizeServerUrl(text) ?: return false
        val sameServer = url == c.settings.serverUrl
        c.settings.update { it.copy(serverUrl = url) }
        if (sameServer) {
            modeComparison = null
            rowMediaCache.clear()
            trafficFeed.reset(serverChanged = false)
        }
        syncRadar()
        syncAir()
        _notices.trySend(Notice.SERVER_SAVED)
        return true
    }

    /** Android 17: the user refused access to devices in the network, where the server is. */
    fun onLocalNetworkRefused() {
        modeComparison = null
        _notices.trySend(Notice.LOCAL_NETWORK_REFUSED)
    }

    /** Access to the local network was just granted: what failed before can load now. */
    fun onServerReachable() {
        modeComparison = null
        trafficFeed.reset(serverChanged = false)
        resumeLiveViewer()
        if (_ui.value.besideCard.panel == Panel.DIRECTIONS && _ui.value.routes.isEmpty()) loadRoutes()
    }

    // ---- other apps ---------------------------------------------------------------------------

    init {
        // The car screen can end navigation while the phone is asking.
        viewModelScope.launch {
            nav.map { it?.arrived }.distinctUntilChanged().collect { arrived ->
                // Android Auto can start guidance while the phone still has its planner.
                if (arrived != null) modeComparison = null
                if (arrived != true) dismissNextTrip()
                // Trips ended by the notification or car don't pass through home().
                if (arrived == null) _ui.update { it.copy(navCamera = NavCamera.FOLLOW) }
            }
        }
    }

    fun dismissNextTrip() {
        _ui.update { it.copy(nextTrip = null) }
    }

    fun openNextTrip(trip: Incoming.Directions) {
        if (nav.value?.arrived != true || _ui.value.nextTrip != trip) return
        c.navigation.stop()
        home()
        openTrip(trip)
    }

    /** A `geo:` link, a navigation link or shared text from another app. */
    fun onIncoming(incoming: Incoming) {
        if (incoming == Incoming.UnsupportedLink) {
            _notices.trySend(Notice.UNSUPPORTED_LINK)
            return
        }
        if (incoming is Incoming.Import) {
            // (beside a trip as well: it is a question, the trip stays on the screen)
            offerTransfer(incoming.value)
            return
        }
        if (incoming is Incoming.Live) {
            // (watched beside a trip as well: it is a marker on the map)
            watchLive(incoming.link)
            return
        }
        val current = nav.value
        if (current?.arrived == true && incoming is Incoming.Directions) {
            _ui.update { it.copy(nextTrip = incoming) }
            return
        }
        if (current != null) {
            // not silently nothing: the trip on the screen is why the link doesn't open
            _notices.trySend(Notice.TRIP_RUNNING)
            return
        }
        home()
        when (incoming) {
            is Incoming.Live, is Incoming.Import, Incoming.UnsupportedLink -> Unit
            is Incoming.SharedDirections -> importDirections(incoming)
            is Incoming.PlaceList -> openSharedList(incoming.value)
            is Incoming.Open -> showPlace(incoming.place)
            is Incoming.Directions -> openTrip(incoming)
            is Incoming.Spot -> {
                val place = pin(incoming.lngLat, incoming.name)
                if (incoming.navigation != null) directionsTo(place, incoming.navigation) else showPlace(place)
            }
            is Incoming.Query -> {
                openSearch()
                onQueryChange(incoming.query)
                val navigation = incoming.navigation ?: return
                // "navigate to <words>": the best match, with its route
                val (center, zoom) = liveSearchBias() ?: (viewCenter to viewZoom)
                navigationSearchJob = viewModelScope.launch {
                    val found = try {
                        c.geocoder.searchPlaces(incoming.query, center, zoom, 1).firstOrNull()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    if (found != null && _ui.value.panel == Panel.SEARCH && _ui.value.query == incoming.query) {
                        back()
                        directionsTo(found, navigation)
                    }
                }
            }
        }
    }
}

/** A vaguer position says nothing about a walk of minutes. */
private const val WALK_MAX_ACCURACY_M = 200.0

/** What planning by junction numbers came to (web: JunctionRoute's messages). */
sealed interface JunctionsOutcome {
    data object Planned : JunctionsOutcome
    data object Invalid : JunctionsOutcome
    data object TooFew : JunctionsOutcome
    data object TooMany : JunctionsOutcome
    data object TooLong : JunctionsOutcome
    data object Failed : JunctionsOutcome
    data class Missing(val number: String, val after: String?) : JunctionsOutcome
}
