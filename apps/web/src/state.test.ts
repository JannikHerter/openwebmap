import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ROUTE_OPTIONS, type RouteOptions } from "./directions/valhalla.ts";
import { parseNavigationUri } from "./lib/incoming.ts";
import { pageKey, snapshotOf, stateFromUrl } from "./lib/url.ts";
import type { Place } from "./search/photon.ts";
import {
  type AppState,
  activeTrack,
  initialState,
  reducer,
  rememberTrack,
  restoredTrack,
  routeRequestKey,
  transitOrder,
  tripKey,
} from "./state.tsx";
import connections from "./transit/fixtures/plan-koeln-duesseldorf.json";
import { type MotisPlanResponse, parsePlan } from "./transit/motis.ts";
import { isLoop } from "./trip/roundTrip.ts";

const place = (lon: number, name = `p${lon}`): Place => ({ id: name, name, lngLat: [lon, 51] });

describe("reducer", () => {
  it("only the current tap can finish a town lookup, even for the same label", () => {
    const label = place(7, "Neustadt");
    const answer = { type: "showPlace", forLabel: label, place: place(7, "R1") } as const;
    const pending = reducer(initialState, { type: "showLabel", label });
    expect(pending.place).toBeUndefined();
    expect(reducer(pending, answer).place).toBe(answer.place);
    for (const next of [
      reducer(pending, { type: "closePlace" }),
      reducer(pending, { type: "showPlace", place: place(8) }),
      reducer(pending, { type: "showLabel", label: { ...label } }),
      reducer(pending, { type: "restore", snapshot: snapshotOf(initialState) }),
    ]) {
      expect(reducer(next, answer)).toBe(next);
    }
  });

  it("dismissing a pending town label brings back what it covered, trip included", () => {
    const trip = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), place(8)],
      categories: ["cafe" as const],
    };
    const card = reducer(trip, { type: "showPlace", place: place(7) });
    const list = { ...trip, view: "category" as const };
    const inVenue = reducer(trip, { type: "showPlace", place: place(7), fromDirectory: true });
    const directory = { ...card, directory: { query: "garden", kind: null } };
    for (const before of [card, list, inVenue, directory]) {
      const pending = reducer(before, { type: "showLabel", label: place(9) });
      expect(pending.place).toBeUndefined();
      expect(reducer(pending, { type: "closePlace" })).toEqual(before);
      // a second label tapped while the first is pending covers the same page
      const second = reducer(pending, { type: "showLabel", label: place(10) });
      expect(reducer(second, { type: "closePlace" })).toEqual(before);
    }
    // changes made meanwhile stay
    const pending = reducer(card, { type: "showLabel", label: place(9) });
    const hidden = reducer(pending, { type: "setTrafficVisible", visible: false });
    expect(reducer(hidden, { type: "closePlace" })).toEqual({ ...card, trafficVisible: false });
    // the found town leaves nothing of the preview behind
    const found = reducer(pending, { type: "showPlace", place: place(9) });
    expect(found).not.toHaveProperty("pendingLabel");
    expect(found).not.toHaveProperty("underLabel");
  });

  it("directions to a pin discard an unfinished navigation link search", () => {
    const pending = reducer(initialState, {
      type: "openNavigation",
      link: { mode: "auto", destination: "Nuremberg" },
    });
    const pin = place(7);
    const card = reducer(pending, { type: "showPlace", place: pin });
    expect(reducer(card, { type: "openDirections", to: pin }).destinationQuery).toBeUndefined();
  });

  it("a motorized two-wheeler request after cycling changes the vehicle for one trip", () => {
    const link = parseNavigationUri("google.navigation:q=52.5163,13.3777&mode=l");
    if (!link) throw new Error("Missing navigation link");
    const trip = reducer({ ...initialState, mode: "bicycle" }, { type: "openNavigation", link });
    expect(trip).toMatchObject({
      view: "directions",
      mode: "auto",
      options: { vehicle: "motorcycle" },
      waypoints: [null, { lngLat: [13.3777, 52.5163] }],
    });
    expect(reducer(trip, { type: "home" }).options.vehicle).toBe("car");
  });

  it("Back to a shared drive keeps newer defaults, even if a Tour or pin follows", () => {
    const own = { ...DEFAULT_ROUTE_OPTIONS, ownVehicle: "leaf", evRangeKm: 240 };
    const link = stateFromUrl("?dir=6,51;7,51&at=2027-01-13T08:00:00Z", own);
    const diesel = reducer(link, {
      type: "setOptions",
      options: { carFuel: "diesel", evRangeKm: 0 },
    });
    const next = reducer(diesel, { type: "openDirections", to: place(8) });
    expect(next.options).toEqual(own);
    expect(next.transitTime.time).toBeUndefined();
    const edited = reducer(next, { type: "setOptions", options: { bikeType: "road" } });
    const back = reducer(edited, { type: "restore", snapshot: snapshotOf(diesel) });
    expect(back.options).toMatchObject({ ownVehicle: "", evRangeKm: 0, carFuel: "diesel" });
    const home = reducer(back, { type: "home" });
    expect(home.options).toEqual(edited.options);
    // Both start a trip whose edits stay on that trip, even though a pin uses the URL reader.
    const pin = reducer(home, { type: "openPinnedRoute", snapshot: snapshotOf(link) });
    const tour = reducer(back, {
      type: "planTour",
      waypoints: [place(1), place(2)],
      outing: { approach: "car" },
      leave: 5,
    });
    expect(tour.options).toEqual({ ...edited.options, walkType: "hike" });
    for (const trip of [pin, tour]) {
      const changed = reducer(trip, { type: "setOptions", options: { avoidFerries: true } });
      expect(reducer(changed, { type: "home" }).options).toEqual(edited.options);
    }
  });

  it("a late answer belongs to its own form, even after another one opens", () => {
    const at: [number, number] = [6.95, 50.94];
    const first = reducer(initialState, { type: "openAddPlace", lngLat: at });
    const form = first.addPlace?.form ?? -1;
    const sending = reducer(first, { type: "addPlaceSending", form });
    expect(sending.addPlace?.sending).toBe(true);
    const snapshot = structuredClone(snapshotOf(sending));
    // closed while sending, another one opened: a new form
    const second = reducer(reducer(sending, { type: "closeAddPlace" }), {
      type: "openAddPlace",
      lngLat: [6.96, 50.95],
    });
    expect(second.addPlace?.form).not.toBe(form);
    const sent = { url: "https://www.openstreetmap.org/note/7", name: "A" };
    const answered = reducer(second, { type: "addPlaceSent", form, sent });
    expect(answered.addPlace).toBe(second.addPlace);
    expect(reducer(answered, { type: "restore", snapshot }).addPlace?.sent).toEqual(sent);
    // the pin stays while its note is on its way
    const own = second.addPlace?.form ?? -1;
    const busy = reducer(second, { type: "addPlaceSending", form: own });
    expect(reducer(busy, { type: "moveAddPlace", lngLat: at }).addPlace?.lngLat).toEqual([
      6.96, 50.95,
    ]);
  });

  it("an Outing is for a walk or a ride, and its time leaves the walk's route alone", () => {
    const walk = { ...initialState, mode: "pedestrian" as const };
    const outing = reducer(walk, { type: "setOuting", outing: { approach: "transit" } });
    expect(outing.outing).toEqual({ approach: "transit" });
    const later = reducer(
      { ...outing, routes: [{} as never], routeStatus: "ready" },
      { type: "setTransitTime", time: { arriveBy: false, time: 1 } },
    );
    expect(later.routes).toHaveLength(1);
    expect(later.transitTime.time).toBe(1);
    expect(reducer(outing, { type: "setMode", mode: "bicycle" }).outing).toBeDefined();
    expect(reducer(outing, { type: "setMode", mode: "auto" }).outing).toBeUndefined();
    expect(reducer(outing, { type: "setOuting" }).outing).toBeUndefined();
  });

  it("a designed Tour becomes a hike from its start over the goal to its end, with an Outing", () => {
    const driving = { ...initialState, mode: "auto" as const, routes: [{} as never] };
    const tour = reducer(driving, {
      type: "planTour",
      waypoints: [place(1), place(2), place(3)],
      outing: { approach: "car" },
      leave: 5,
    });
    expect(tour.view).toBe("directions");
    expect(tour.mode).toBe("pedestrian");
    expect(tour.options.walkType).toBe("hike");
    expect(tour.waypoints.map((w) => w?.name)).toEqual(["p1", "p2", "p3"]);
    expect(tour.outing).toEqual({ approach: "car" });
    expect(tour.routes).toEqual([]);
    expect(tour.transitTime).toEqual({ arriveBy: false, time: 5 });
    // for that trip only: the next one has the options and time from before
    for (const next of [
      reducer(tour, { type: "openDirections", to: place(4) }),
      reducer(
        reducer(tour, {
          type: "planTour",
          waypoints: [place(1)],
          outing: { approach: "transit" },
          leave: 6,
        }),
        {
          type: "home",
        },
      ),
    ]) {
      expect(next.options).toBe(driving.options);
      expect(next.transitTime).toBe(driving.transitTime);
      expect(next.beforeTour).toBeUndefined();
    }
    // back (browser history) to the Tour's trip: still the Tour's, the device's options with it
    const left = reducer(tour, { type: "home" });
    const back = reducer(left, { type: "restore", snapshot: snapshotOf(tour) });
    expect(back.options.walkType).toBe("hike");
    expect(back.beforeTour?.options).toEqual(driving.options);
    // Back in either direction keeps the device speed, even after a trip-only change.
    const speeds = { pedestrian: 5 };
    const saved = reducer(left, { type: "setOptions", options: { speeds } });
    const reopened = reducer(saved, { type: "restore", snapshot: snapshotOf(tour) });
    expect(reopened.beforeTour?.options.speeds).toEqual(speeds);
    // (so is what the lists show)
    const sure = reducer(left, { type: "setOptions", options: { chances: true } });
    expect(reducer(sure, { type: "restore", snapshot: snapshotOf(driving) }).options.chances).toBe(
      true,
    );
    const changed = reducer(reopened, {
      type: "setOptions",
      options: { speeds: { pedestrian: 4 } },
    });
    expect(
      reducer(changed, { type: "restore", snapshot: snapshotOf(driving) }).options.speeds,
    ).toEqual(speeds);
    // an own vehicle edited or deleted there is so on the device, another one is for that trip
    const leaf = { ownVehicle: "leaf", evRangeKm: 240, evBatteryKwh: 39 };
    const owner = reducer(reopened, { type: "home" });
    const ours = reducer(owner, { type: "setOptions", options: leaf });
    const there = reducer(ours, { type: "restore", snapshot: snapshotOf(tour) });
    const after = (options: Partial<RouteOptions>, edited?: string) =>
      reducer(reducer(there, { type: "setOptions", options, edited }), { type: "home" }).options;
    expect(after({ ...leaf, evRangeKm: 220 }, "leaf")).toMatchObject({ ...leaf, evRangeKm: 220 });
    const { ownVehicle, evRangeKm, evBatteryKwh } = DEFAULT_ROUTE_OPTIONS;
    const none = { ownVehicle, evRangeKm, evBatteryKwh };
    expect(after(none, "leaf")).toMatchObject(none);
    expect(after(none)).toMatchObject(leaf);
    // and back from it to before: no Tour any more
    expect(
      reducer(back, { type: "restore", snapshot: snapshotOf(driving) }).beforeTour,
    ).toBeUndefined();
  });

  it("a Stage becomes a hike along its route, a designed Tour drops a track left over", () => {
    const track: [number, number][] = [
      [6.7, 50.3],
      [6.6, 50.2],
    ];
    const stage = reducer(initialState, {
      type: "planTour",
      waypoints: [place(1), place(2)],
      outing: { approach: "transit" },
      leave: 5,
      track: { points: track, stageName: "E10" },
    });
    expect(stage.track?.stageName).toBe("E10");
    expect(stage.mode).toBe("pedestrian");
    const tour = reducer(stage, {
      type: "planTour",
      waypoints: [place(1), place(2), place(3)],
      outing: { approach: "transit" },
      leave: 5,
    });
    expect(tour.track).toBeUndefined();
    const hikes = reducer(initialState, {
      type: "showHikes",
      route: { id: "r1", name: "R" },
      at: [1, 2],
    });
    expect(hikes.view).toBe("hikes");
    expect(hikes.hikes).toEqual({ route: { id: "r1", name: "R" }, at: [1, 2] });
  });

  it("a card's lookup of tags belongs to that card only (its photos wait for it)", () => {
    const tapped = reducer(initialState, { type: "showPlace", place: place(7), lookingUp: true });
    expect(tapped.lookingUp).toBe("p7");
    // a lookup that ended for a card no longer shown changes nothing
    expect(reducer(tapped, { type: "lookedUp", id: "p8" })).toBe(tapped);
    const missed = reducer(tapped, { type: "lookedUp", id: "p7" });
    expect(missed.lookedUp).toBe("p7");
    // the next card, or one brought back by Back/Forward, starts without them
    for (const next of [
      reducer(missed, { type: "showPlace", place: place(7) }),
      reducer(missed, { type: "restore", snapshot: snapshotOf(missed) }),
    ]) {
      expect(next.lookingUp).toBeUndefined();
      expect(next.lookedUp).toBeUndefined();
    }
  });

  it("only a nearby result returns to the list, including after browser Forward", () => {
    const anchor = place(7);
    const list = reducer(initialState, { type: "showCategory", category: "pharmacy", anchor });
    const card = reducer(list, {
      type: "showPlace",
      place: place(8),
      fromNearby: {
        center: anchor.lngLat,
        openOnly: true,
        askFilters: [],
        filters: new Set(),
        chargerFilters: new Set(),
        nearestFirst: false,
        cheapestFirst: false,
        quickestFirst: false,
        scrollTop: 140,
      },
    });
    const forward = reducer(list, { type: "restore", snapshot: structuredClone(snapshotOf(card)) });
    expect(forward.nearbyList).toEqual(card.nearbyList);
    expect(forward.nearbyList?.scrollTop).toBe(140);
    // Opening the original place from the list, or searching again, leaves the list behind.
    const resumed = reducer(card, {
      type: "restore",
      snapshot: { ...snapshotOf(list), nearbyList: card.nearbyList },
    });
    expect(reducer(resumed, { type: "showPlace", place: anchor }).nearbyList).toBeUndefined();
    expect(reducer(card, { type: "showPlace", place: place(9) }).nearbyList).toBeUndefined();
    expect(reducer(card, { type: "showCategory", category: "cafe" }).nearbyList).toBeUndefined();
  });

  it("'Search this area' in a place's list is a list of the area, a page of its own", () => {
    const around = reducer(initialState, {
      type: "showCategory",
      category: "restaurant",
      anchor: place(7),
    });
    const area = reducer(around, { type: "dropCategoryAnchor", center: [7.1, 51] });
    expect(area.view).toBe("category");
    expect(area.categories).toEqual(["restaurant"]);
    expect(area.anchor).toBeUndefined();
    expect(area.areaCenter).toEqual([7.1, 51]);
    expect(pageKey(area)).not.toBe(pageKey(around));
    // forward to it again: the same middle, not wherever the map is
    const restored = reducer(initialState, { type: "restore", snapshot: snapshotOf(area) });
    expect(restored.areaCenter).toEqual([7.1, 51]);
    expect(restored.anchor).toBeUndefined();
    // the app's Back (not the browser's): to the place's list, also from a second area
    const further = reducer(area, { type: "dropCategoryAnchor", center: [7.2, 51] });
    const back = reducer(
      reducer(initialState, { type: "restore", snapshot: snapshotOf(further) }),
      {
        type: "backFromArea",
      },
    );
    expect(back.anchor?.name).toBe("p7");
    expect(back.areaCenter).toBeUndefined();
    expect(back.categories).toEqual(["restaurant"]);
    expect(pageKey(back)).toBe(pageKey(around));
  });

  it("a list opened afresh is counted (its sort starts over), a chip toggled is not", () => {
    const one = reducer(initialState, { type: "showCategory", category: "restaurant" });
    const toggled = reducer(one, { type: "toggleCategory", category: "cafe" });
    const again = reducer(toggled, { type: "showCategory", category: "museum" });
    expect(toggled.categoryOpens).toBe(one.categoryOpens);
    expect(again.categoryOpens).not.toBe(toggled.categoryOpens);
  });

  it("setting a waypoint opens directions and clears old routes", () => {
    const s = reducer(
      { ...initialState, routes: [{} as never], routeStatus: "ready" },
      { type: "setWaypoint", index: 1, place: place(7) },
    );
    expect(s.view).toBe("directions");
    expect(s.routes).toEqual([]);
    expect(s.waypoints[1]?.name).toBe("p7");
  });

  it("a late address follows its pin, leaving a newer edit and the chosen route alone", () => {
    const pin = { ...place(7), isPin: true };
    const named = { ...pin, name: "Bonn", namedNear: true };
    const answer = { type: "nameWaypoint", pin, place: named } as const;
    const trip = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), pin],
      routes: [{} as never],
      routeStatus: "ready" as const,
    };
    const moved = reducer(trip, { type: "swapWaypoints" });
    const picking = reducer(moved, { type: "pickOnMap", index: 1 });
    expect(reducer(picking, answer)).toMatchObject({ picking: 1, waypoints: [named, place(6)] });
    // Two drags can have the same rounded pin id. Only the exact pin may be named.
    const edited = reducer(trip, { type: "setWaypoint", index: 1, place: { ...pin } });
    expect(reducer(edited, answer)).toBe(edited);
    const closed = reducer(trip, { type: "home" });
    expect(reducer(closed, answer)).toBe(closed);

    const driving = reducer(trip, { type: "startNavigation" });
    const resolved = reducer(driving, answer);
    expect(resolved.waypoints[1]).toBe(named);
    expect(resolved.plannedWaypoints).toBe(resolved.waypoints);
    expect(reducer(resolved, { type: "stopNavigation" }).routes).toBe(trip.routes);
    const rerouted = reducer(driving, { type: "reroute", waypoints: [place(5), pin] });
    const arrived = reducer(rerouted, answer);
    expect(arrived.waypoints).toEqual([place(5), named]);
    expect(arrived.plannedWaypoints).toEqual([place(6), named]);
  });

  it("a stop keeps its stay when its address comes, when it moves and when it is dragged", () => {
    const pin = { ...place(7), isPin: true };
    const visit = { stayMin: 45 };
    const trip = reducer(
      { ...initialState, view: "directions", mode: "pedestrian", waypoints: [place(6), pin, null] },
      { type: "setVisit", index: 1, visit },
    );
    const named = reducer(trip, { type: "nameWaypoint", pin, place: { ...pin, name: "Bonn" } });
    expect(named.waypoints[1]).toEqual({ ...pin, name: "Bonn", visit });
    const dragged = { type: "setWaypoint", index: 1, place: place(8) } as const;
    expect(reducer(named, { ...dragged, moved: true }).waypoints[1]).toEqual({
      ...place(8),
      visit,
    });
    // another place there: the stay was for the first
    expect(reducer(named, dragged).waypoints[1]).toEqual(place(8));
    const moved = reducer(named, {
      type: "reorderWaypoints",
      order: [1, 0, 2],
      basedOn: tripKey(named),
    });
    expect(moved.waypoints[0]?.visit).toEqual(visit);
    expect(reducer(moved, { type: "setVisit", index: 0 }).waypoints[0]).not.toHaveProperty("visit");
  });

  it("only a drive is planned again for a stay: a walk takes as long at any time", () => {
    const trip = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), place(7), place(8)],
      routes: [{} as never],
      routeStatus: "ready" as const,
    };
    const set = { type: "setVisit", index: 1, visit: { stayMin: 45 } } as const;
    expect(reducer({ ...trip, mode: "pedestrian" }, set).routes).toBe(trip.routes);
    expect(reducer({ ...trip, mode: "auto" }, set).routes).toEqual([]);
  });

  it("removing the stop being chosen on the map cancels the pick, even at the end", () => {
    const waypoints = [place(6), place(7), place(8)];
    for (const index of [1, 2]) {
      const next = reducer(
        { ...initialState, waypoints, picking: index },
        { type: "removeWaypoint", index },
      );
      expect(next.picking).toBeUndefined();
      expect(next.waypoints).toEqual(waypoints.filter((_, i) => i !== index));
    }
  });

  it("choosing on the map follows the same row when a stop is inserted or removed", () => {
    const waypoints = [place(6), place(7), place(8)];
    const before = { ...initialState, waypoints, picking: 2 };
    const added = reducer(before, { type: "addWaypoint" });
    expect(added.waypoints).toEqual([place(6), place(7), null, place(8)]);
    expect(added.picking).toBe(3);
    expect(reducer(added, { type: "removeWaypoint", index: 0 }).picking).toBe(2);
    // Removing a row ahead of a via mustn't leave its picker on the destination.
    const via = { ...before, picking: 1 };
    expect(reducer(via, { type: "removeWaypoint", index: 0 }).picking).toBe(0);
    expect(reducer(via, { type: "removeWaypoint", index: 2 }).picking).toBe(1);
    expect(reducer(via, { type: "addWaypoint" }).picking).toBe(1);
  });

  it("a replacement trip drops the old stop's map picker", () => {
    const before = { ...initialState, waypoints: [place(6), place(7), place(8)], picking: 2 };
    const waypoints = [place(1), place(2)];
    const track = waypoints.map((w) => w.lngLat);
    expect(reducer(before, { type: "setTrack", track, waypoints }).picking).toBeUndefined();
    expect(reducer(before, { type: "openDirections" }).picking).toBeUndefined();
    expect(
      reducer(before, { type: "planTour", waypoints, outing: { approach: "car" }, leave: 5 })
        .picking,
    ).toBeUndefined();
  });

  it("cancels the map picker only when navigation starts", () => {
    const picking = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), place(7)],
      picking: 1,
    };
    const start = { type: "startNavigation" } as const;
    expect(reducer(picking, start)).toBe(picking); // no route yet
    const driving = reducer({ ...picking, routes: [{} as never] }, start);
    expect(driving.view).toBe("navigating");
    expect(driving.picking).toBeUndefined();
    expect(driving.plannedWaypoints).toBe(picking.waypoints);
    expect(reducer(driving, { type: "stopNavigation" }).picking).toBeUndefined();
  });

  it("a new stop order asks for a new route and ends choosing on the map", () => {
    const s = reducer(
      {
        ...initialState,
        waypoints: [place(6), place(7), place(8)],
        routes: [{} as never],
        routeStatus: "ready",
        picking: 1,
      },
      { type: "setWaypoints", waypoints: [place(7), place(6), place(8)] },
    );
    expect(s.routes).toEqual([]);
    expect(s.picking).toBeUndefined();
    expect(s.waypoints.map((w) => w?.name)).toEqual(["p7", "p6", "p8"]);
  });

  it("swapping two stops at the same place keeps the route (nothing would ask again)", () => {
    const here = (name: string): Place => ({ id: name, name, lngLat: [7, 51] });
    const s = reducer(
      {
        ...initialState,
        waypoints: [place(6), here("Café"), here("Bakery")],
        routes: [{} as never],
        routeStatus: "ready",
      },
      { type: "setWaypoints", waypoints: [place(6), here("Bakery"), here("Café")] },
    );
    expect(s.routes).toHaveLength(1);
    expect(s.routeStatus).toBe("ready");
    expect(s.waypoints[1]?.name).toBe("Bakery");
  });

  it("options that ask nothing new keep the route (nothing would ask again)", () => {
    const shown = {
      ...initialState,
      waypoints: [place(6), place(7)],
      routes: [{} as never],
      routeStatus: "ready" as const,
    };
    const same = reducer(shown, { type: "setOptions", options: { evRangeKm: 0 } });
    expect(same.routes).toHaveLength(1);
    expect(same.routeStatus).toBe("ready");
    const electric = reducer(shown, { type: "setOptions", options: { evRangeKm: 300 } });
    expect(electric.options.evRangeKm).toBe(300);
    expect(electric.routes).toBe(shown.routes);
    expect(electric.routeStatus).toBe("ready");
    const eco = reducer(electric, { type: "setOptions", options: { eco: true } });
    expect(eco.routes).toEqual([]);
    // public transport doesn't use a car's options
    const transit = { ...shown, mode: "transit" as const, itineraries: [{} as never] };
    const tolls = reducer(transit, { type: "setOptions", options: { avoidTolls: true } });
    expect(tolls.options.avoidTolls).toBe(true);
    expect(tolls.itineraries).toHaveLength(1);
  });

  it("Back restores the EV range without discarding a route the router won't fetch again", () => {
    const directions = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), place(7)],
      routes: [{} as never],
      routeStatus: "ready" as const,
    };
    const driving = reducer(directions, { type: "startNavigation" });
    const stopped = reducer(driving, { type: "stopNavigation" });
    const electric = reducer(stopped, {
      type: "setOptions",
      options: { evRangeKm: 300, carFuel: "diesel" },
    });
    const back = reducer(electric, { type: "restore", snapshot: snapshotOf(driving) });
    expect(back.options.evRangeKm).toBe(directions.options.evRangeKm);
    expect(back.options.carFuel).toBe("diesel");
    expect(routeRequestKey(back)).toBe(routeRequestKey(electric));
    expect(back.routes).toBe(directions.routes);
    expect(back.routeStatus).toBe("ready");
    const changed = reducer(electric, { type: "setOptions", options: { avoidTolls: true } });
    const ready = reducer(changed, { type: "routesLoaded", routes: [{} as never] });
    expect(reducer(ready, { type: "restore", snapshot: snapshotOf(driving) }).routes).toEqual([]);
    // an own vehicle belongs to the device: added, edited or deleted, it isn't the trip's of then
    const leaf = { ownVehicle: "leaf", evRangeKm: 240, evBatteryKwh: 39 };
    const own = reducer(electric, { type: "setOptions", options: leaf });
    const reload = stateFromUrl("?dir=6,51;7,51&ev=240", own.options);
    const edited = reducer(own, { type: "setOptions", options: { ...leaf, evRangeKm: 220 } });
    expect(
      reducer(edited, { type: "restore", snapshot: snapshotOf(reload) }).options.evRangeKm,
    ).toBe(220);
    expect(reducer(own, { type: "restore", snapshot: snapshotOf(driving) }).options).toMatchObject(
      leaf,
    );
    const { ownVehicle, evRangeKm, evBatteryKwh } = DEFAULT_ROUTE_OPTIONS;
    const none = { ownVehicle, evRangeKm, evBatteryKwh };
    const deleted = reducer(own, { type: "setOptions", options: none });
    expect(reducer(deleted, { type: "restore", snapshot: snapshotOf(own) }).options).toMatchObject(
      none,
    );
  });

  it("keeps a pin address that arrived while its stops were being reordered", () => {
    const pin = { ...place(7), isPin: true };
    const before = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), pin, place(8), place(9)],
    };
    const named = { ...pin, name: "Bonn" };
    const trip = reducer(before, { type: "nameWaypoint", pin, place: named });
    const moved = reducer(trip, {
      type: "reorderWaypoints",
      order: [0, 2, 1, 3],
      basedOn: tripKey(before),
    });
    expect(moved.waypoints[2]).toBe(named);
  });

  it("drops a late result computed for a trip that has changed since", () => {
    const before = { ...initialState, waypoints: [place(6), place(7), place(8), place(9)] };
    const basedOn = tripKey(before);
    const moved = reducer(before, {
      type: "setWaypoints",
      waypoints: [place(7), place(6), place(8), place(9)],
    });
    const late = reducer(moved, {
      type: "reorderWaypoints",
      order: [0, 2, 1, 3],
      basedOn,
    });
    expect(late).toBe(moved);
    const onTime = reducer(before, {
      type: "reorderWaypoints",
      order: [0, 2, 1, 3],
      basedOn,
    });
    expect(onTime.waypoints.map((w) => w?.name)).toEqual(["p6", "p8", "p7", "p9"]);
    // an empty stop added meanwhile counts as a change too
    const added = reducer(before, { type: "addWaypoint" });
    expect(added.waypoints).toHaveLength(5);
    const lateAfterAdd = reducer(added, {
      type: "reorderWaypoints",
      order: [0, 2, 1, 3],
      basedOn,
    });
    expect(lateAfterAdd.waypoints).toHaveLength(5);
  });

  it("a map click fills only the first empty row of the original waypoint list", () => {
    const trip = {
      ...initialState,
      view: "directions" as const,
      waypoints: [place(6), null, null],
    };
    const click = { type: "fillNextWaypoint" as const, basedOn: trip.waypoints, place: place(7) };
    const filled = reducer(trip, click);
    expect(filled.waypoints).toEqual([place(6), place(7), null]);

    // Even another blank at the very same index isn't the row the click was for.
    const removed = reducer(trip, { type: "removeWaypoint", index: 1 });
    const picking = reducer(trip, { type: "pickOnMap", index: 2 });
    const left = reducer(trip, { type: "showSettings" });
    for (const changed of [removed, filled, picking, left]) {
      expect(reducer(changed, click)).toBe(changed);
    }

    const fresh = reducer(filled, { ...click, basedOn: filled.waypoints, place: place(8) });
    expect(fresh.waypoints).toEqual([place(6), place(7), place(8)]);
  });

  it("keeps navigating when the start is replaced during a reroute", () => {
    const s = reducer(
      { ...initialState, view: "navigating", waypoints: [place(6), place(7)] },
      { type: "setWaypoint", index: 0, place: place(6.5) },
    );
    expect(s.view).toBe("navigating");
  });

  it("a route taken as it came is asked for again once another tab has dropped it", () => {
    const trip = { ...initialState, view: "directions" as const, mode: "auto" as const };
    const taken = reducer(trip, {
      type: "takeRoute",
      waypoints: [place(6), place(7)],
      route: {} as never,
    });
    expect(taken.takenRoute).toBe(routeRequestKey(taken));
    const bike = reducer(taken, { type: "setMode", mode: "bicycle" });
    const back = reducer(bike, { type: "setMode", mode: "auto" });
    expect(back.routes).toEqual([]);
    expect(back.takenRoute).not.toBe(routeRequestKey(back));
  });

  it("'Try again' asks for the same trip once more", () => {
    const once = reducer(initialState, { type: "retryRoutes" });
    const twice = reducer(once, { type: "retryRoutes" });
    expect(twice.routeAttempt).toBe(2);
    expect(twice.waypoints).toBe(initialState.waypoints);
  });

  it("refreshing moves the stops at 'my location' to where the user is now", () => {
    const here: Place = { id: "my-location", name: "Here", lngLat: [6, 51], isMyLocation: true };
    const before = { ...initialState, view: "directions" as const, waypoints: [here, place(7)] };
    const after = reducer(before, { type: "retryRoutes", here: [6.1, 51.1] });
    expect(after.waypoints[0]).toEqual({ ...here, lngLat: [6.1, 51.1] });
    expect(after.waypoints[1]).toBe(before.waypoints[1]);
    expect(routeRequestKey(after)).not.toBe(routeRequestKey(before));
  });
});

describe("GPX tracks", () => {
  const track: Array<[number, number]> = [
    [6, 51],
    [6.5, 51.1],
    [7, 51],
  ];
  const withTrack = reducer(initialState, {
    type: "setTrack",
    track,
    waypoints: [
      { id: "a", name: "start", lngLat: [6, 51] },
      { id: "b", name: "end", lngLat: [7, 51] },
    ],
  });

  it("remembers a Stage name with its points and still reads older unnamed tracks", () => {
    let stored = JSON.stringify(track);
    vi.stubGlobal("sessionStorage", {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value;
      },
    });
    try {
      expect(restoredTrack()).toEqual({ points: track });
      const stage = { points: track, stageName: "E10" };
      rememberTrack(stage);
      expect(restoredTrack()).toEqual(stage);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is followed while the trip runs between its ends", () => {
    expect(activeTrack(withTrack)?.points).toBe(track);
  });
  it("keeps numbered junctions as junctions when reversing the trip", () => {
    const trip = { ...withTrack, track: { points: track, junctions: true as const } };
    const swapped = reducer(trip, { type: "swapWaypoints" });
    expect(activeTrack(swapped)).toEqual({ points: track.toReversed(), junctions: true });
  });
  it("stops counting once the trip changes", () => {
    const changed = reducer(withTrack, { type: "setWaypoint", index: 1, place: place(8) });
    expect(activeTrack(changed)).toBeUndefined();
  });
  it("is removed by 'Stop'", () => {
    expect(reducer(withTrack, { type: "clearTrack" }).track).toBeUndefined();
  });
});

describe("isLoop", () => {
  it("is true for a round trip only", () => {
    expect(isLoop([place(6, "a"), place(6.1), place(6.2), place(6, "a")])).toBe(true);
    expect(isLoop([place(6), place(7)])).toBe(false);
    expect(isLoop([place(6), place(6.1), place(6.2), place(7)])).toBe(false);
  });
});

describe("routes and their extras", () => {
  const route = (id: string, timeS: number, lengthM = 1000) =>
    ({ id, timeS, lengthM, shape: [], maneuvers: [], via: [] }) as never;

  it("selects the quickest car route even when it arrives later, until the driver chooses", () => {
    const state = { ...initialState, view: "directions", mode: "auto" } as const;
    const first = route("r0", 660, 12000);
    const routes = [first, route("r1", 600, 11000), route("r2", 600, 10000)];
    const loaded = reducer(state, { type: "routesLoaded", routes });
    expect(loaded.selectedRoute).toBe(2);
    const single = reducer(state, { type: "routesLoaded", routes: [first] });
    const more = reducer(single, { type: "routesEnriched", routes });
    expect(more.selectedRoute).toBe(2);
    // a turn of the first route is open: the choice comes, the route stays
    const inspected = reducer(single, { type: "routesEnriched", routes, inspecting: true });
    expect(inspected.routes).toHaveLength(3);
    expect(inspected.selectedRoute).toBe(0);
    const picked = reducer(more, { type: "selectRoute", index: 0 });
    expect(reducer(picked, { type: "routesEnriched", routes }).selectedRoute).toBe(0);
    expect(
      reducer({ ...state, mode: "bicycle" }, { type: "routesLoaded", routes }).selectedRoute,
    ).toBe(0);
  });

  it("keeps the selected route until the travel mode actually changes", () => {
    const loaded = reducer(
      { ...initialState, view: "directions", mode: "auto", waypoints: [place(6), place(7)] },
      { type: "routesLoaded", routes: [route("r0", 600), route("r1", 660)] },
    );
    const picked = reducer(loaded, { type: "selectRoute", index: 1 });
    expect(reducer(picked, { type: "setMode", mode: "auto" })).toBe(picked);

    const walk = reducer(picked, { type: "setMode", mode: "pedestrian" });
    expect(walk).toMatchObject({
      mode: "pedestrian",
      routes: [],
      selectedRoute: 0,
      routeStatus: "idle",
    });
  });

  it("adds the extras to the routes they belong to, keeping the selection", () => {
    const loaded = reducer(
      { ...initialState, view: "directions" },
      { type: "routesLoaded", routes: [route("r0", 600), route("r1", 660)] },
    );
    const picked = reducer(loaded, { type: "selectRoute", index: 1 });
    const enriched = reducer(picked, {
      type: "routesEnriched",
      routes: [{ ...(route("r0", 600) as object), baselineTimeS: 540 } as never, route("r1", 660)],
    });
    expect(enriched.selectedRoute).toBe(1);
    expect((enriched.routes[0] as { baselineTimeS?: number }).baselineTimeS).toBe(540);
    // extras of an older request don't land on newer routes
    expect(reducer(picked, { type: "routesEnriched", routes: [route("r0", 999)] })).toBe(picked);
  });

  it("adds the alternatives we found after the router's routes", () => {
    const loaded = reducer(
      { ...initialState, view: "directions" },
      { type: "routesLoaded", routes: [route("r0", 600)] },
    );
    const more = reducer(loaded, {
      type: "routesEnriched",
      routes: [route("r0", 600), route("r1", 640)],
    });
    expect(more.routes.map((r) => r.id)).toEqual(["r0", "r1"]);
    expect(more.selectedRoute).toBe(0);
    // not after the routes of another request, nor onto a list a new request has cleared
    expect(
      reducer(loaded, { type: "routesEnriched", routes: [route("r0", 700), route("r1", 640)] }),
    ).toBe(loaded);
    const cleared = { ...loaded, routes: [] };
    expect(reducer(cleared, { type: "routesEnriched", routes: [route("r0", 600)] })).toBe(cleared);
    // navigation started with the first route: it keeps its list
    const driving = { ...loaded, view: "navigating" as const };
    expect(
      reducer(driving, { type: "routesEnriched", routes: [route("r0", 600), route("r1", 640)] })
        .routes,
    ).toHaveLength(1);
  });
});

describe("driving a trip planned for later", () => {
  it("navigates with today's traffic and returns to the planned time afterwards", () => {
    const later = { arriveBy: false, time: Date.parse("2026-12-01T07:00:00Z") };
    const planned = {
      ...initialState,
      view: "directions" as const,
      transitTime: later,
      routes: [{ id: "r0", timeS: 600 } as never],
    };
    const driving = reducer(planned, { type: "startNavigation" });
    expect(driving.transitTime.time).toBeUndefined();
    expect(reducer(driving, { type: "stopNavigation" }).transitTime).toEqual(later);
    // Browser Back can leave navigation without Stop. A pin opened next still leaves now.
    const home = reducer(driving, { type: "restore", snapshot: snapshotOf(initialState) });
    const pin = reducer(home, {
      type: "openPinnedRoute",
      snapshot: snapshotOf({ ...planned, transitTime: initialState.transitTime }),
    });
    expect(snapshotOf(pin).transitTime?.time).toBeUndefined();
  });
});

describe("fewer transfers", () => {
  const { itineraries } = parsePlan(connections as MotisPlanResponse);
  const trip = { ...initialState, mode: "transit" as const, fewerTransfers: true };

  it("keeps the current minute and the selection when earlier trips are added", () => {
    const loaded = reducer(trip, {
      type: "itinerariesLoaded",
      requestedAt: Date.parse("2026-11-20T18:09:45Z"),
      itineraries: itineraries.slice(1),
      cursors: { earlier: "before" },
    });
    expect(loaded.selectedRoute).toBe(0);
    const paged = reducer(loaded, {
      type: "itinerariesLoaded",
      page: "earlier",
      itineraries,
    });
    expect(paged.itineraries[paged.selectedRoute]).toBe(itineraries[1]);
    expect(transitOrder(paged).map(([index]) => index)).toEqual([1, 2, 0]);
    const restored = reducer(paged, { type: "setFewerTransfers", on: false });
    expect(restored.itineraries[restored.selectedRoute]).toBe(itineraries[1]);
    expect(routeRequestKey(restored)).toBe(routeRequestKey(paged));
  });

  it("selects the latest direct train that meets the deadline, or a change if neither does", () => {
    const arrive = (time: string) =>
      reducer(
        { ...trip, transitTime: { arriveBy: true, time: Date.parse(time) } },
        { type: "itinerariesLoaded", itineraries },
      ).selectedRoute;
    expect(arrive("2026-11-20T18:45Z")).toBe(2);
    expect(arrive("2026-11-20T18:34Z")).toBe(1);
    expect(arrive("2026-11-20T18:26Z")).toBe(0);
  });
});

describe("preferred transit modes", () => {
  const [change, direct, later] = parsePlan(connections as MotisPlanResponse).itineraries;
  const ride = change?.legs.find((leg) => leg.kind === "transit");
  if (!change || !direct || !later || !ride) throw new Error("Missing Köln trips");
  const metro = { ...change, legs: [ride, { ...ride, vehicle: "subway" as const }] };
  const bus = { ...later, legs: [{ ...ride, vehicle: "bus" as const }] };
  const itineraries = [direct, { ...metro, cancelled: true }, metro, bus];
  const prefer = (over: Partial<AppState>) =>
    reducer(
      { ...initialState, mode: "transit", itineraries, ...over },
      { type: "setPreferredModes", modes: ["subway", "bus"] },
    );
  const order = (state: AppState) => transitOrder(state).map(([index]) => index);

  it.each(["depart at", "leave now"])(
    "respects the original minute after paging earlier (%s)",
    (when) => {
      const at = Date.parse("2026-11-20T10:00:45Z");
      const early = { ...bus, id: "early", start: Date.parse("2026-11-20T09:55Z") };
      const onTime = { ...bus, id: "on time", start: Date.parse("2026-11-20T10:05Z") };
      const train = { ...direct, start: onTime.start + 60_000 };
      const loaded = reducer(
        {
          ...initialState,
          mode: "transit",
          transitTime: when === "leave now" ? { arriveBy: false } : { arriveBy: false, time: at },
        },
        {
          type: "itinerariesLoaded",
          requestedAt: when === "leave now" ? onTime.start + 45_000 : early.start,
          itineraries: [train, onTime],
          cursors: { earlier: "before" },
        },
      );
      const paged = reducer(loaded, {
        type: "itinerariesLoaded",
        page: "earlier",
        itineraries: [early],
      });
      const chosen = prefer(paged);
      expect(chosen.itineraries[chosen.selectedRoute]?.id).toBe(onTime.id);
      expect(order(chosen)).toEqual([1, 0, 2]);
      const manual = reducer(chosen, { type: "selectRoute", index: 0 });
      expect(manual.itineraries[manual.selectedRoute]).toBe(early);
    },
  );

  it("puts mixed trips with any selected mode first, not cancelled or late ones", () => {
    const depart = prefer({});
    expect(order(depart)).toEqual([2, 3, 0, 1]);
    expect(depart.selectedRoute).toBe(2);
    expect(prefer({ transitTime: { arriveBy: true, time: bus.end } }).selectedRoute).toBe(3);
    const arrive = prefer({ transitTime: { arriveBy: true, time: metro.end } });
    expect(order(arrive)).toEqual([2, 0, 1, 3]);
    expect(arrive.selectedRoute).toBe(2);
    const cleared = reducer(depart, { type: "setPreferredModes", modes: [] });
    expect(order(cleared)).toEqual([0, 1, 2, 3]);
    expect(cleared.selectedRoute).toBe(2);
  });

  it("orders the preferred trips by transfers when both preferences are on", () => {
    expect([metro.transfers, bus.transfers]).toEqual([1, 0]);
    const both = prefer({ fewerTransfers: true });
    expect(order(both)).toEqual([3, 2, 0, 1]);
    expect(both.selectedRoute).toBe(3);
  });

  it("selects a trip with a shared vehicle only when no other uses the modes", () => {
    const rental = { ...ride, kind: "rental" } as unknown as (typeof metro.legs)[number];
    const byBike = { ...metro, legs: [...metro.legs, rental] };
    const chosen = (...trips: AppState["itineraries"]) => {
      const state = prefer({
        sharing: { status: "ready", firstCount: trips.length, rentalsFirst: false },
        selectedRoute: trips.length,
        itineraries: [...trips, byBike],
      });
      return state.itineraries[state.selectedRoute];
    };
    expect(chosen(direct)).toBe(byBike);
    expect(chosen(direct, bus)).toBe(bus);
  });
});

describe("routeRequestKey", () => {
  // transit paging (TransitPanel) drops a late page whose key isn't the current one
  const trip = {
    ...initialState,
    mode: "transit" as const,
    waypoints: [place(6.9), place(6.8)],
  };
  it("keeps a transit selection and its pages when only skipped stops change", () => {
    const before = {
      ...trip,
      view: "directions" as const,
      waypoints: [place(6), place(7), place(8), place(9)],
      routeStatus: "ready" as const,
      itineraries: [{} as never, {} as never],
      selectedRoute: 1,
      transitCursors: { later: "next" },
    };
    const moved = reducer(before, {
      type: "setWaypoints",
      waypoints: [place(6), place(8), place(7), place(9)],
    });
    const replaced = reducer(moved, { type: "setWaypoint", index: 1, place: place(5) });
    const removed = reducer(replaced, { type: "removeWaypoint", index: 2 });
    const back = reducer(removed, { type: "restore", snapshot: snapshotOf(before) });
    for (const edited of [moved, replaced, removed, back]) {
      expect(routeRequestKey(edited)).toBe(routeRequestKey(before));
      expect(edited.itineraries).toBe(before.itineraries);
      expect(edited.selectedRoute).toBe(1);
      expect(edited.transitCursors).toBe(before.transitCursors);
    }
    expect(tripKey(removed)).not.toBe(tripKey(before));
    for (const edited of [
      reducer(removed, { type: "setWaypoint", index: 1, place: null }),
      reducer(removed, { type: "removeWaypoint", index: 0 }),
      reducer(removed, { type: "swapWaypoints" }),
    ]) {
      expect(routeRequestKey(edited)).not.toBe(routeRequestKey(before));
      expect(edited.itineraries).toEqual([]);
    }
    const street = { ...before, mode: "auto" as const };
    expect(routeRequestKey({ ...street, waypoints: moved.waypoints })).not.toBe(
      routeRequestKey(street),
    );
  });

  it("changes with the transit options, not with the others", () => {
    const key = routeRequestKey(trip);
    const regional = { ...trip, options: { ...trip.options, regionalOnly: true } };
    expect(routeRequestKey(regional)).not.toBe(key);
    const wheelchair = { ...trip, options: { ...trip.options, wheelchair: true } };
    expect(routeRequestKey(wheelchair)).not.toBe(key);
    const tolls = { ...trip, options: { ...trip.options, avoidTolls: !trip.options.avoidTolls } };
    expect(routeRequestKey(tolls)).toBe(key);
  });
});

describe("how sure the arrivals are", () => {
  const chancesId = "of this search";
  const { itineraries } = parsePlan({ ...connections, chancesId } as MotisPlanResponse);
  const answer = (asked: string, inTime: number[]) => ({
    type: "chancesLoaded" as const,
    asked,
    trips: new Map(
      inTime.map((chance, i) => [
        itineraries[i]?.id ?? "",
        { chances: { likely: 0, inTime: chance, guessed: false } },
      ]),
    ),
  });
  const search = reducer(initialState, { type: "itinerariesLoaded", itineraries });
  const suggested = (state: AppState) => state.itineraries.map((it) => it.recommended === true);

  it("an answer for another search with the same trains is left out", () => {
    const now = reducer(search, answer("of an older search", [0.97]));
    expect(now.itineraries).toEqual(search.itineraries);
    expect(suggested(reducer(search, answer(chancesId, [0.97])))).toEqual([true, false, false]);
  });

  it("none is suggested where walking is as quick, and never a cancelled one", () => {
    const [first, ...others] = itineraries;
    if (!first) throw new Error("not in the Köln fixture");
    const walk = {
      ...first,
      id: "walk",
      durationS: 60,
      legs: first.legs.filter((l) => l.kind === "walk"),
    };
    const { chances: _none, ...onFoot } = walk;
    const listed = (all: typeof itineraries) =>
      reducer(search, { type: "itinerariesLoaded", itineraries: all });
    const answered = (all: typeof itineraries) =>
      suggested(reducer(listed(all), answer(chancesId, [0.99, 0.96, 0.5])));
    expect(answered([onFoot, ...itineraries])).toEqual([false, false, false, false]);
    expect(answered([first, ...others.map((it) => ({ ...it, cancelled: true }))])).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("somebody who picked the one that was suggested stays with it", () => {
    expect(search.selectedRoute).toBe(0);
    const chances = answer(chancesId, [0.5, 0.97, 0.4]);
    expect(reducer(search, chances).selectedRoute).toBe(1);
    const chosen = reducer(search, { type: "selectRoute", index: 0 });
    expect(reducer(chosen, chances).selectedRoute).toBe(0);
    // (a new search is a new choice)
    const again = reducer(chosen, { type: "itinerariesLoaded", itineraries });
    expect(reducer(again, chances).selectedRoute).toBe(1);
  });

  const bikes = itineraries.map((it) => ({
    ...it,
    id: `${it.id} by bike`,
    chances: { asked: "with bikes" },
    legs: it.legs.map((l) => (l.kind === "walk" ? { ...l, kind: "rental" as const } : l)),
  }));

  it("a list with shared vehicles gets its own answer and leaves the first one's suggestion", () => {
    const answered = answer("with bikes", []);
    const later = { likely: 0, inTime: 0.99, guessed: false };
    for (const { id } of bikes) answered.trips.set(id, { chances: later });
    const first = reducer(initialState, {
      type: "itinerariesLoaded",
      itineraries,
      sharing: "loading",
    });
    const both = reducer(first, { type: "sharingLoaded", plan: { itineraries: bikes } });
    // whichever answer is there first
    const theirsLast = reducer(reducer(both, answer(chancesId, [0.5, 0.97, 0.4])), answered);
    const theirsFirst = reducer(both, answered);
    expect(theirsFirst.selectedRoute).toBe(0);
    for (const state of [theirsLast, reducer(theirsFirst, answer(chancesId, [0.5, 0.97, 0.4]))]) {
      expect(suggested(state)).toEqual([false, true, false, false, false, false]);
      expect(state.selectedRoute).toBe(1);
      expect(state.itineraries.slice(3).map((it) => it.chances)).toEqual([later, later, later]);
    }
  });

  it("the selection stays in the first list where only a shared one has a preferred mode", () => {
    const boats = bikes.map((it) => ({
      ...it,
      legs: it.legs.map((l) => (l.kind === "transit" ? { ...l, vehicle: "ferry" as const } : l)),
    }));
    const preferring = { ...initialState, preferredModes: ["ferry" as const] };
    const first = reducer(preferring, {
      type: "itinerariesLoaded",
      itineraries,
      sharing: "loading",
    });
    const both = reducer(first, { type: "sharingLoaded", plan: { itineraries: boats } });
    const chances = answer(chancesId, [0.5, 0.97, 0.4]);
    expect(reducer(both, chances).selectedRoute).toBe(1);
    // (one the preference moved it to is left alone too)
    const asked = reducer(both, { type: "setPreferredModes", modes: ["ferry"] });
    expect(asked.selectedRoute).toBeGreaterThanOrEqual(itineraries.length);
    expect(reducer(asked, chances).selectedRoute).toBe(asked.selectedRoute);
  });

  it("an answer leaves the trips it says nothing new about as they are, with what is live", () => {
    const first = reducer(search, answer(chancesId, [0.97, 0.99, 0.4]));
    expect(reducer(first, answer("of an older search", [0.5]))).toBe(first);
    const both = reducer(
      {
        ...first,
        sharing: { status: "loading", firstCount: first.itineraries.length, rentalsFirst: false },
      },
      { type: "sharingLoaded", plan: { itineraries: bikes } },
    );
    const now = reducer(both, answer("with bikes", []));
    for (const [i, it] of first.itineraries.entries()) expect(now.itineraries[i]).toBe(it);
    // another page: only the one suggested before and the one suggested now change
    const next = itineraries.map((it) => ({
      ...it,
      id: `${it.id} next`,
      start: it.start + 1,
      chances: { asked: "next page" },
    }));
    const paged = { ...first, itineraries: [...first.itineraries, ...next] };
    const sure = { chances: { likely: 0, inTime: 0.99, guessed: false } };
    const later = { ...answer("next page", []), trips: new Map([[next[1]?.id ?? "", sure]]) };
    const after = reducer(paged, later).itineraries;
    const same = first.itineraries.map((it, i) => after[i] === it);
    expect(same).toEqual(first.itineraries.map((it) => !it.recommended));
  });

  it("another page keeps what is known", () => {
    const known = reducer(search, answer(chancesId, [0.97]));
    const paged = reducer(known, { type: "itinerariesLoaded", page: "later", itineraries });
    expect(paged.itineraries[0]?.chances).toEqual(known.itineraries[0]?.chances);
  });
});
