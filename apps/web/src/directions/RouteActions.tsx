import { useId, useState } from "react";
import { download } from "../lib/exchange.ts";
import { toGPXRoute } from "../lib/exportGpx.ts";
import { bboxOf } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { shareableUrl } from "../lib/url.ts";
import { LiveShare, useLiveShareCard } from "../live/LiveShare.tsx";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { EmbedDialog } from "../ui/EmbedDialog.tsx";
import { Icon } from "../ui/Icon.tsx";
import { QrDialog } from "../ui/QrDialog.tsx";
import { PinRoute } from "./PinnedRoutes.tsx";
import { creditCaption, mapCredit, photoCredits } from "./printCredits.ts";
import type { Route } from "./valhalla.ts";

/**
 * Takes a picture of the whole route for the printout (WebGL canvases don't print reliably):
 * fit the route without the panel offset, wait for its tiles, capture, restore the view.
 * With the credits of what is in it: their licences ask for them on paper too, so without them
 * there is no picture.
 */
async function snapshotRoute(
  map: ReturnType<typeof useMap>,
  route: Route,
  globe: boolean,
): Promise<{ src: string; credits: HTMLElement } | undefined> {
  // map style not loaded yet: print without the picture
  if (!map) return undefined;
  const before = {
    center: map.getCenter(),
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    padding: map.getPadding(),
  };
  const [w, s, e, n] = bboxOf(route.shape);
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  map.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: 40, duration: 0, bearing: 0, pitch: 0 },
  );
  const complete = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 3000);
    map.once("idle", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  // The globe mixes tile zooms (it is flat from zoom 12 on), and so does a map still loading.
  const asked = photoCredits(map, !complete || (globe && map.getZoom() < 12));
  const src = await capture(map);
  const ofMap = mapCredit(map);
  map.jumpTo(before);
  const photos = await asked;
  if (!src || !ofMap.length || !photos) return undefined;
  return { src, credits: creditCaption(ofMap, photos) };
}

function capture(map: NonNullable<ReturnType<typeof useMap>>): Promise<string | undefined> {
  return new Promise((resolve) => {
    const capture = () => {
      try {
        resolve(map.getCanvas().toDataURL("image/png"));
      } catch {
        resolve(undefined);
      }
    };
    // the drawing buffer is only readable right after a frame was rendered
    const timer = setTimeout(capture, 1000);
    map.once("render", () => {
      clearTimeout(timer);
      capture();
    });
    map.triggerRepaint();
  });
}

/**
 * The picture lives directly in <body>, outside React, so re-renders of the panel can't drop
 * it between taking it and the print dialog.
 */
function setPrintPicture(picture: Awaited<ReturnType<typeof snapshotRoute>>) {
  const id = "owm-print-map";
  document.getElementById(id)?.remove();
  if (!picture) return;
  const figure = document.createElement("figure");
  figure.id = id;
  figure.className = "print-only print-figure";
  const img = document.createElement("img");
  img.className = "print-map";
  img.alt = t("routeMap");
  img.src = picture.src;
  figure.append(img, picture.credits);
  document.body.prepend(figure);
}

export function RouteActions({
  route,
  following,
  alternative,
  waypoints,
}: {
  route: Route;
  following: boolean;
  alternative: boolean;
  waypoints: Place[];
}) {
  const map = useMap();
  const [{ globe }] = useMapLayers();
  const hasMyLocation = waypoints.some((w) => w.isMyLocation);
  const hintId = useId();
  const hint = following
    ? t(hasMyLocation ? "shareTrackLocationHint" : "shareTrackHint")
    : alternative
      ? t(hasMyLocation ? "shareAlternativeLocationHint" : "shareAlternativeHint")
      : undefined;
  const linkHint = hint ? hintId : undefined;
  const [qr, setQr] = useState(false);
  const [embed, setEmbed] = useState(false);
  const [copied, setCopied] = useState(false);
  const live = useLiveShareCard();
  const title = waypoints.map((w) => w.name).join(" → ");

  const share = async () => {
    const url = shareableUrl();
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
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
  };

  const print = async () => {
    setPrintPicture(await snapshotRoute(map, route, globe));
    window.print();
  };

  const gpx = () => {
    const date = new Date().toISOString().slice(0, 10);
    const file = `openwebmap-route-${date}.gpx`;
    download(
      file,
      toGPXRoute(
        title,
        route.shape,
        waypoints.map((w) => ({ name: w.name, lngLat: w.lngLat })),
      ),
      "application/gpx+xml",
    );
  };

  const tile = (icon: string, label: string, onClick: () => void, describedBy?: string) => (
    <button type="button" className="tile-button" onClick={onClick} aria-describedby={describedBy}>
      <span className="tile-icon">
        <Icon name={icon} size={18} />
      </span>
      <span>{label}</span>
    </button>
  );

  return (
    <>
      <div className="route-actions">
        {hint ? (
          <p className="fact info" id={hintId}>
            <Icon name="info" size={16} />
            <span>{hint}</span>
          </p>
        ) : null}
        <PinRoute />
        {tile("share", copied ? t("linkCopied") : t("share"), () => void share(), linkHint)}
        {tile("phone", t("sendToPhone"), () => setQr(true), linkHint)}
        {/* not from "My location": the line would publish where the user stands (the app's
            own link leaves that point out), and the embed has no start without it */}
        {hasMyLocation ? null : tile("embed", t("embed"), () => setEmbed(true))}
        {tile("download", t("exportRouteGpx"), gpx)}
        {tile("print", t("print"), () => void print())}
        {/* on the way somewhere is when people share where they are */}
        {live.available ? (
          <button
            type="button"
            className={`tile-button${live.shown ? " active" : ""}`}
            onClick={live.activate}
            // a running share's card can't close: no toggle then
            {...(live.running ? {} : { "aria-expanded": live.shown })}
            {...(live.shown ? { "aria-controls": live.id } : {})}
          >
            <span className="tile-icon">
              <Icon name="live" size={18} />
            </span>
            <span>{t("liveShare")}</span>
          </button>
        ) : null}
      </div>
      {live.shown ? (
        <div className="route-extra" id={live.id}>
          <LiveShare titled />
        </div>
      ) : null}
      {qr ? (
        <QrDialog
          url={shareableUrl()}
          note={following ? hint : undefined}
          onClose={() => setQr(false)}
        />
      ) : null}
      {embed ? (
        <EmbedDialog
          appUrl={shareableUrl()}
          shape={route.shape}
          title={title}
          onClose={() => setEmbed(false)}
        />
      ) : null}
    </>
  );
}
