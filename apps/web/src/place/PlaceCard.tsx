import type { PlaceDescription } from "@openwebmap/shared";
import { useEffect, useRef, useState } from "react";
import { ChargingInfo, isChargingStation } from "../charging/ChargingInfo.tsx";
import { AddStopButton, useAddStop } from "../directions/AddStop.tsx";
import { loadCore } from "../engine/core.ts";
import { FuelInfo } from "../fuel/FuelInfo.tsx";
import { isFuelStation } from "../fuel/fuel.ts";
import { language, t } from "../lib/i18n.ts";
import { isBuilding } from "../map/house.ts";
import { DesignTour, isTourGoal } from "../outing/DesignTour.tsx";
import { isCarPark, ParkingInfo } from "../parking/ParkingInfo.tsx";
import { parkHere } from "../parking/parked.ts";
import { cardLocalName, type Place } from "../search/photon.ts";
import { plusCodeOf } from "../search/plusCode.ts";
import { SunOutside } from "../sky/SunOutside.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { StreetViewer } from "../street/StreetViewer.tsx";
import { Departures } from "../transit/Departures.tsx";
import { isTransitStop } from "../transit/stops.ts";
import { AddressText } from "../ui/AddressText.tsx";
import { ScrollRow } from "../ui/CategoryChips.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { EmbedDialog } from "../ui/EmbedDialog.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { QrDialog } from "../ui/QrDialog.tsx";
import { AirQualityInfo } from "../weather/AirQualityInfo.tsx";
import { Forecast } from "../weather/Forecast.tsx";
import { WeatherWarnings } from "../weather/WeatherWarnings.tsx";
import { AirportTerminals, airportCode, isAirport } from "./AirportTerminals.tsx";
import { AtThisPlace, usePlacesInside } from "./AtThisPlace.tsx";
import { addPhotoUrl } from "./addPhoto.ts";
import { type CardAddress, cardAddress, cardPhones, pronunciation, telUrl } from "./address.ts";
import { admission } from "./admission.ts";
import { isApproximate } from "./approximate.ts";
import { menuUrl, placeAttributes, reservationUrl, servesFood } from "./attributes.ts";
import { onHoursChange } from "./currentHours.ts";
import { facilityLine } from "./facilities.ts";
import { evaluateOpeningHours, nextChangeText, type OpeningInfo } from "./openingHours.ts";
import { cuisineLabel, kindLabel } from "./osmLabels.ts";
import { OVERTURE_ID, overtureCredit, overtureParams, overtureSource } from "./overture.ts";
import { PlaceAccessibility } from "./PlaceAccessibility.tsx";
import { PhotoGallery, usePlaceMedia } from "./PlaceMedia.tsx";
import { PlaceReviews } from "./PlaceReviews.tsx";
import { PlaceTime } from "./PlaceTime.tsx";
import { Pronunciation } from "./Pronunciation.tsx";
import { hotelStarsLabel } from "./ratings.ts";
import { SavedDetails } from "./SavedDetails.tsx";
import { findSaved, type SavedPlace, withSaved } from "./saved.ts";
import { changeWithUndo, useSaved } from "./savedStore.ts";
import { foreignLanguageName } from "./textLanguage.ts";
import { VenueBusyness } from "./VenueBusyness.tsx";
import { visitorAccess } from "./visitorAccess.ts";

/** "Wikipedia", or "Wikipedia (in German)" for a text in another language than the UI's. */
function SourceLink({ text }: { text: PlaceDescription }) {
  const foreign = foreignLanguageName(text.lang, language);
  return (
    <a href={text.url} target="_blank" rel="noopener noreferrer" className="muted">
      {foreign ? t("sourceInLanguage", { source: text.source, language: foreign }) : text.source}
    </a>
  );
}

/** The source's link, then its licence (Wikipedia and Wikivoyage: CC BY-SA, which asks for both). */
function SourceCredit({ text }: { text: PlaceDescription }) {
  return (
    <span className="muted">
      <SourceLink text={text} />
      {text.license ? (
        <>
          {" · "}
          <LicensedText text={text.license} />
        </>
      ) : null}
    </span>
  );
}

function osmUrl(place: Place): string {
  if (place.osm) return `https://www.openstreetmap.org/${place.osm.type}/${place.osm.id}`;
  const [lon, lat] = place.lngLat;
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`;
}

function editUrl(place: Place): string {
  if (place.osm) return `https://www.openstreetmap.org/edit?${place.osm.type}=${place.osm.id}`;
  const [lon, lat] = place.lngLat;
  return `https://www.openstreetmap.org/note/new#map=19/${lat}/${lon}`;
}

function VisitorAccess({ place }: { place: Place }) {
  const message = visitorAccess(place);
  if (!message) return null;
  return (
    <p className="small">
      {t(message)}{" "}
      <a href={osmUrl(place)} target="_blank" rel="noopener noreferrer">
        OpenStreetMap
      </a>
    </p>
  );
}

function normalizeUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** A small button that copies `text`; "Copied" next to it for a moment (and to screen readers). */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch {
      window.prompt(label, text);
    }
  }
  // one flex item with its status: an empty status adds no gap to the row
  return (
    <span className="copy-control">
      <button
        type="button"
        className="icon-button small copy-button"
        aria-label={label}
        title={label}
        onClick={() => void copy()}
      >
        <Icon name="copy" size={16} />
      </button>
      <span className="muted" role="status">
        {done ? t("copied") : ""}
      </span>
    </span>
  );
}

/** "· Wikidata" after a value the card took from there (OSM had none). */
function ContactSource({ source }: { source: CardAddress["source"] }) {
  if (!source) return null;
  return (
    <>
      {" · "}
      <a className="muted" href={source.url} target="_blank" rel="noopener noreferrer">
        {source.name}
      </a>
    </>
  );
}

export function shareUrl(place: Place): string {
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("place", `${place.lngLat[0].toFixed(6)},${place.lngLat[1].toFixed(6)}`);
  url.searchParams.set("name", place.name);
  if (isApproximate(place)) url.searchParams.set("approx", "1");
  if (place.osm) url.searchParams.set("osm", `${place.osm.type[0]}${place.osm.id}`);
  for (const [key, value] of overtureParams(place)) url.searchParams.set(key, value);
  if (place.category) url.searchParams.set("cat", place.category);
  return url.toString();
}

export function PlaceCard({
  place,
  lookupFailed,
  terminalPicker,
}: {
  place: Place;
  lookupFailed: boolean;
  terminalPicker: React.RefObject<HTMLDialogElement | null>;
}) {
  const dispatch = useDispatch();
  const [saved, setSaved] = useSaved();
  const [opening, setOpening] = useState<OpeningInfo | undefined>();
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // a chosen search result leaves focus nowhere (the field closes): continue on the card
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per place
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [place.id]);
  const mine = findSaved(saved, place);
  const isSaved = !!mine;
  const tags = place.tags ?? {};
  const change = opening && nextChangeText(opening);
  const website = tags.website ?? tags["contact:website"];
  const overture = overtureSource(place);
  // A shared link has no public hours until its OSM lookup finishes.
  const { lookedUp } = useAppState();
  const venue = place.tags || lookedUp === place.id ? place.osm : undefined;

  // While the lookup runs, fetch what reads the hours: on a slow line they would wait for it after.
  const mayHaveHours = !!place.osm && (!place.tags || !!place.tags.opening_hours);
  useEffect(() => {
    if (mayHaveHours) void loadCore().catch(() => {});
  }, [mayHaveHours]);

  useEffect(() => {
    setOpening(undefined);
    const value = tags.opening_hours;
    if (!value) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    const refresh = () =>
      evaluateOpeningHours(value, place.lngLat, {
        ...(place.country ? { country: place.country } : {}),
        ...(place.state ? { state: place.state } : {}),
      })
        .then((info) => {
          if (cancelled) return;
          setOpening(info);
          if (info) stop = onHoursChange([[place.lngLat, info]], refresh);
        })
        // What reads them is loaded on first use; after a deploy an open tab may not find its old
        // file any more. Then we simply keep showing the raw opening_hours text.
        .catch(() => {});
    void refresh();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [tags.opening_hours, place.lngLat, place.country, place.state]);

  // opened while a trip is planned
  const stop = useAddStop(place);

  const [qr, setQr] = useState(false);
  const [embed, setEmbed] = useState(false);
  const [streetPhotos, setStreetPhotos] = useState(false);
  // the card a Tour is being designed to (another card has none open)
  const [tourTo, setTourTo] = useState<string | undefined>();
  const tour = tourTo === place.id;

  async function share() {
    const url = shareUrl(place);
    if (navigator.share) {
      try {
        await navigator.share({ title: place.name, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // copying not allowed here (permissions, insecure context): show it to copy by hand
      window.prompt(t("copyThisLink"), url);
    }
  }

  const plusCode = plusCodeOf(place.lngLat);

  const media = usePlaceMedia(place);
  const inside = usePlacesInside(place);
  const addPhoto = addPhotoUrl(place);
  const address = cardAddress(place, media?.contact);
  const localName = !place.isPin && cardLocalName(place);
  const entry = admission(place);
  const phones = cardPhones(place, media?.contact);
  const words = pronunciation(place, media?.contact);
  const reservation = reservationUrl(place);
  const attributes = placeAttributes(tags, !!reservation);
  const email = tags.email ?? tags["contact:email"];
  const menu = menuUrl(tags);
  // a menu the map doesn't know yet: easy to pass on to OpenStreetMap's mappers (only for a
  // mapped place with details, so not while those are still being looked up)
  // the tag itself, not whether it makes a link: "ask at the bar" is the mappers' to fix
  const canAddMenu =
    !!place.osm && !!place.tags && !place.tags["website:menu"] && servesFood(place.category);
  const wikipedia = media?.description?.source === "Wikipedia" ? media.description.url : undefined;
  const subtitle = [
    kindLabel(place.category),
    cuisineLabel(tags.cuisine),
    hotelStarsLabel(place.category, tags.stars),
    isAirport(place) ? airportCode(tags) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className="place-card" aria-label={place.name}>
      {media?.photos.length ? <PhotoGallery photos={media.photos} name={place.name} /> : null}
      <header className="place-header">
        <div className="place-icon">
          <Icon name={place.isPin ? "pin" : categoryIcon(place.category)} size={22} />
        </div>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {place.isPin ? t("droppedPin") : place.name}
          </h2>
          {isApproximate(place) ? <p>{t("importRoughAddress")}</p> : null}
          {localName ? (
            <p>
              <bdi>{localName}</bdi>
            </p>
          ) : null}
          {subtitle ? <p className="muted">{subtitle}</p> : null}
          <VisitorAccess place={place} />
          {place.isPin ? (
            <>
              {/* where it is, not only coordinates */}
              {place.namedNear ? (
                <p className="muted">{t("nearbyPlace", { place: place.name })}</p>
              ) : null}
              <p className="muted">
                <bdi dir="ltr">
                  {place.lngLat[1].toFixed(5)}, {place.lngLat[0].toFixed(5)}
                </bdi>
              </p>
            </>
          ) : null}
          {lookupFailed ? <p className="muted">{t("detailsUnavailable")}</p> : null}
          {!place.isMyLocation && (
            <PlaceTime key={`${place.id}:${place.lngLat}`} to={place.lngLat} />
          )}
        </div>
        {words ? <Pronunciation key={place.id} {...words} /> : null}
      </header>

      <ScrollRow className="place-actions">
        {stop ? <AddStopButton {...stop} /> : null}
        <button
          type="button"
          className={`action${stop ? "" : " primary"}`}
          aria-haspopup={isAirport(place) ? "dialog" : undefined}
          onClick={() => {
            if (terminalPicker.current) terminalPicker.current.showModal();
            else dispatch({ type: "openDirections", to: place });
          }}
        >
          <Icon name="directions" />
          <span>{t("directions")}</span>
        </button>
        {/* a spot on the map or a house without a place: the one looked for may be missing */}
        {place.isPin || isBuilding(place) ? (
          <button
            type="button"
            className="action"
            onClick={() => dispatch({ type: "openAddPlace", lngLat: place.lngLat })}
          >
            <Icon name="plus" />
            <span>{t("addPlaceHere")}</span>
          </button>
        ) : null}
        {place.isPin || isCarPark(place) ? (
          <button
            type="button"
            className="action"
            onClick={() => dispatch({ type: "showPlace", place: parkHere(place.lngLat) })}
          >
            <Icon name="parking" />
            <span>{t("parkedHere")}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`action${isSaved ? " active" : ""}`}
          aria-pressed={isSaved}
          onClick={() => {
            if (!mine) {
              setSaved((prev) => withSaved(prev, place));
              return;
            }
            const remove = (prev: SavedPlace[]) => prev.filter((p) => p.id !== mine.id);
            // its lists, note and label go with it: more than the star can bring back
            if (mine.list || mine.note || mine.label || mine.ownLabel)
              changeWithUndo(t("placeRemoved", { name: place.name }), remove);
            else setSaved(remove);
          }}
        >
          <Icon name="star" filled={isSaved} />
          <span>{isSaved ? t("saved") : t("save")}</span>
        </button>
        <button type="button" className="action" onClick={() => void share()}>
          <Icon name="share" />
          <span>{copied ? t("linkCopied") : t("share")}</span>
        </button>
        <button type="button" className="action" onClick={() => setQr(true)}>
          <Icon name="phone" />
          <span>{t("sendToPhone")}</span>
        </button>
        {/* where the user stands, titled "Your location" for every visitor: nothing to embed */}
        {place.isMyLocation ? null : (
          <button type="button" className="action" onClick={() => setEmbed(true)}>
            <Icon name="embed" />
            <span>{t("embed")}</span>
          </button>
        )}
        <button
          type="button"
          className="action"
          onClick={() => dispatch({ type: "showReach", place })}
        >
          <Icon name="reach" />
          <span>{t("reachable")}</span>
        </button>
        {isTourGoal(place.category) ? (
          <button
            type="button"
            className={`action${tour ? " active" : ""}`}
            aria-pressed={tour}
            onClick={() => setTourTo(tour ? undefined : place.id)}
          >
            <Icon name="mountain" />
            <span>{t("designTourAction")}</span>
          </button>
        ) : null}
        <button type="button" className="action" onClick={() => setStreetPhotos(true)}>
          <Icon name="camera" />
          <span>{t("streetPhotos")}</span>
        </button>
      </ScrollRow>

      {tour ? <DesignTour goal={place} onClose={() => setTourTo(undefined)} /> : null}

      {place.isMyLocation ? null : <SavedDetails key={place.id} place={place} entry={mine} />}

      {qr ? <QrDialog url={shareUrl(place)} onClose={() => setQr(false)} /> : null}
      {embed ? (
        <EmbedDialog
          appUrl={shareUrl(place)}
          title={place.isPin ? t("droppedPin") : place.name}
          onClose={() => setEmbed(false)}
        />
      ) : null}
      {streetPhotos ? (
        <StreetViewer
          lngLat={place.lngLat}
          name={place.name}
          onClose={() => setStreetPhotos(false)}
        />
      ) : null}

      {isTransitStop(place) ? (
        <Departures key={`board-${place.id}-${place.lngLat}`} place={place} />
      ) : null}

      {/* (SavedDetails, its sibling, has the bare id as key) */}
      <PlaceAccessibility key={`access-${place.id}`} place={place} inside={inside} />

      {media?.description ? (
        <p className="place-description">
          <span lang={media.description.lang} dir="auto">
            {media.description.text}
          </span>{" "}
          <SourceCredit text={media.description} />
        </p>
      ) : null}

      {media?.travel ? (
        <p className="place-description place-travel">
          <strong>{t("travelGuide")}:</strong>{" "}
          <span lang={media.travel.lang} dir="auto">
            {media.travel.text}
          </span>{" "}
          <SourceCredit text={media.travel} />
        </p>
      ) : null}

      <WeatherWarnings points={[place.lngLat]} />
      <Forecast lngLat={place.lngLat} />
      <AirQualityInfo lngLat={place.lngLat} />
      <SunOutside place={place} />
      {place.facility ? (
        <div className="place-facility">
          <p>
            {[
              place.facility.kind === "drinking_water" ? t("facilityWater") : t("toilets"),
              place.name !== place.facility.location && place.facility.location,
              facilityLine(place.facility),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="muted small">
            {t("facilityCheck")} · <LicensedText text={place.facility.credit} />
          </p>
        </div>
      ) : null}
      {isChargingStation(place) ? <ChargingInfo place={place} /> : null}
      {isCarPark(place) ? <ParkingInfo place={place} /> : null}
      {venue ? (
        <VenueBusyness
          key={`busyness-${venue.type}${venue.id}`}
          osm={venue}
          hours={
            tags.opening_hours
              ? { value: tags.opening_hours, lngLat: place.lngLat, region: place }
              : undefined
          }
        />
      ) : null}
      {isFuelStation(place) ? <FuelInfo place={place} /> : null}
      {isAirport(place) ? (
        <AirportTerminals key={`terminals-${place.id}`} place={place} picker={terminalPicker} />
      ) : null}

      {attributes.length ? (
        <ul className="place-attributes" aria-label={t("features")}>
          {attributes.map((a) => (
            <li key={a.key}>
              <Icon name={a.icon} size={15} />
              {a.label}
            </li>
          ))}
        </ul>
      ) : null}

      <ul className="place-details">
        {address ? (
          <li>
            <Icon name="pin" />
            <span className="detail-text">
              <AddressText text={address.text} country={place.country} />
              <ContactSource source={address.source} />
            </span>
            <CopyButton text={address.text} label={t("copyAddress")} />
          </li>
        ) : null}
        <li className="place-plus-code">
          <Icon name="plusCode" />
          <span>
            <span className="visually-hidden">{t("plusCode")}: </span>
            {plusCode}
          </span>
          <CopyButton text={plusCode} label={t("copyPlusCode")} />
        </li>
        {entry ? (
          <li>
            <Icon name="info" />
            <div>
              {entry.label ? (
                <div>
                  {t(entry.label)}
                  {entry.charge ? (
                    <>
                      {" · "}
                      <bdi dir="ltr">{entry.charge}</bdi>
                    </>
                  ) : null}
                  {" · "}
                  <a
                    className="muted"
                    href={osmUrl(place)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    OpenStreetMap
                  </a>
                </div>
              ) : null}
              {entry.charge ? <div className="muted">{t("admissionPriceHint")}</div> : null}
              {entry.link ? (
                <a href={entry.link.url} target="_blank" rel="noopener noreferrer">
                  {t(entry.link.label, { site: entry.link.site })}
                </a>
              ) : null}
            </div>
          </li>
        ) : null}
        {tags.opening_hours ? (
          <li>
            <Icon name="clock" />
            <div>
              {opening && place.facility?.report?.working !== false ? (
                <>
                  <span className={`oh-state ${opening.state}`}>
                    {opening.state === "open"
                      ? t("openNow")
                      : opening.state === "closed"
                        ? t("closedNow")
                        : t("openingHours")}
                  </span>
                  {change ? <span className="muted"> · {change}</span> : null}
                  <details className="oh-week">
                    <summary>{t("openingHours")}</summary>
                    <table>
                      <tbody>
                        {opening.week.map((d) => (
                          <tr key={d.label} className={d.today ? "today" : undefined}>
                            <th>{d.label}</th>
                            <td>{d.ranges}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              ) : (
                <span>{tags.opening_hours}</span>
              )}
            </div>
          </li>
        ) : null}
        {reservation ? (
          <li>
            <Icon name="calendar" />
            <a href={reservation.href} target="_blank" rel="noopener noreferrer">
              {t("reserveTable")} · <bdi dir="ltr">{reservation.hostname}</bdi>
            </a>
          </li>
        ) : null}
        {website ? (
          <li>
            <Icon name="globe" />
            <a href={normalizeUrl(website)} target="_blank" rel="noopener noreferrer">
              {website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
            </a>
          </li>
        ) : null}
        {menu ? (
          <li>
            <Icon name="menu" />
            <a href={menu} target="_blank" rel="noopener noreferrer">
              {t("menuLink")}
            </a>
          </li>
        ) : canAddMenu ? (
          <li>
            <Icon name="menu" />
            <button
              type="button"
              className="link-button"
              onClick={() =>
                dispatch({
                  type: "openReport",
                  kind: "menu",
                  lngLat: place.lngLat,
                  name: place.name,
                  ...(place.osm ? { osm: place.osm } : {}),
                })
              }
            >
              {t("menuAdd")}
            </button>
          </li>
        ) : null}
        {phones.numbers.map((phone) => (
          <li key={phone}>
            <Icon name="phone" />
            <span className="detail-text">
              {/* "+49 30 22610" in any language ("22610 30 49+" in Arabic otherwise) */}
              <a href={telUrl(phone)} dir="ltr">
                {phone}
              </a>
              <ContactSource source={phones.source} />
            </span>
            <CopyButton text={phone} label={t("copyPhone")} />
          </li>
        ))}
        {email ? (
          <li>
            <Icon name="mail" />
            <a href={`mailto:${email}`}>{email}</a>
          </li>
        ) : null}
        {wikipedia ? (
          <li>
            <Icon name="wikipedia" />
            <a href={wikipedia} target="_blank" rel="noopener noreferrer">
              Wikipedia
            </a>
          </li>
        ) : null}
      </ul>

      {inside ? <AtThisPlace inside={inside} /> : null}

      <PlaceReviews key={`reviews-${place.id}`} place={place} />

      {overture ? (
        <p className="place-source muted">
          {t("overturePlace")} <LicensedText text={overtureCredit(overture)} />
        </p>
      ) : null}

      <footer className="place-footer">
        <button
          type="button"
          className="link-button"
          onClick={() =>
            dispatch({
              type: "openReport",
              lngLat: place.lngLat,
              ...(place.isPin ? {} : { name: place.name }),
              ...(overture ? { overture: tags[OVERTURE_ID] ?? "" } : {}),
            })
          }
        >
          <Icon name="warning" size={16} /> {t("reportProblem")}
        </button>
        {place.osm ? (
          <a href={editUrl(place)} target="_blank" rel="noopener noreferrer">
            <Icon name="edit" size={16} /> {t("editOsm")}
          </a>
        ) : null}
        {addPhoto ? (
          <a href={addPhoto} target="_blank" rel="noopener noreferrer" title={t("addPhotoHint")}>
            <Icon name="camera" size={16} /> {t("addPhoto")}
          </a>
        ) : null}
        <a href={osmUrl(place)} target="_blank" rel="noopener noreferrer" className="muted">
          OpenStreetMap
        </a>
      </footer>
    </article>
  );
}
