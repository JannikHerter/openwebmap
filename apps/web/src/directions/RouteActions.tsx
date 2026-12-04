import { useEffect, useId, useState } from "react";
import { download, toGPXRoute } from "../lib/exchange.ts";
import { bboxOf } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { shareableUrl } from "../lib/url.ts";
import { canShareLive, LiveShare, useLiveShareIdle } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { QrDialog } from "../ui/QrDialog.tsx";
import type { Route } from "./valhalla.ts";

/**
 * Takes a picture of the whole route for the printout (WebGL canvases don't print reliably):
 * fit the route without the panel offset, wait for its tiles, capture, restore the view.
 */
async function snapshotRoute(
  map: ReturnType<typeof useMap>,
  route: Route,
): Promise<string | undefined> {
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
  map.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: 40, duration: 0, bearing: 0, pitch: 0 },
  );
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3000);
    map.once("idle", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const picture = await capture(map);
  map.jumpTo(before);
  return picture;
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
function setPrintPicture(src: string | undefined) {
  const id = "owm-print-map";
  document.getElementById(id)?.remove();
  if (!src) return;
  const img = document.createElement("img");
  img.id = id;
  img.className = "print-only print-map";
  img.alt = t("routeMap");
  img.src = src;
  document.body.prepend(img);
}

export function RouteActions({ route, waypoints }: { route: Route; waypoints: Place[] }) {
  const map = useMap();
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const liveId = useId();
  // the tile starts a share; a running one (from here or from Settings) shows in its card
  const idle = useLiveShareIdle();
  const running = canShareLive() && !idle;
  // a share started elsewhere opens the card too, so it stays (with Start) once it ends
  useEffect(() => {
    if (running) setLiveOpen(true);
  }, [running]);
  const title = waypoints.map((w) => w.name).join(" → ");

  const share = async () => {
    const url = shareableUrl();
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch {
        // cancelled — fall back to copying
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
    setPrintPicture(await snapshotRoute(map, route));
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

  /** `expanded`: the button opens a section below (live sharing). */
  const tile = (icon: string, label: string, onClick: () => void, expanded?: boolean) => (
    <button
      type="button"
      className={`tile-button${expanded ? " active" : ""}`}
      onClick={onClick}
      {...(expanded !== undefined ? { "aria-expanded": expanded } : {})}
      {...(expanded ? { "aria-controls": liveId } : {})}
    >
      <span className="tile-icon">
        <Icon name={icon} size={18} />
      </span>
      <span>{label}</span>
    </button>
  );

  return (
    <>
      <div className="route-actions">
        {tile("share", copied ? t("linkCopied") : t("share"), () => void share())}
        {tile("phone", t("sendToPhone"), () => setQr(true))}
        {tile("download", t("exportRouteGpx"), gpx)}
        {tile("print", t("print"), () => void print())}
        {/* on the way somewhere is when people share where they are */}
        {canShareLive()
          ? tile(
              "live",
              t("liveShare"),
              // while a share runs its card stays open: the tile leads there
              () =>
                running
                  ? document.getElementById(liveId)?.querySelector<HTMLElement>("h3")?.focus()
                  : setLiveOpen((o) => !o),
              liveOpen || running,
            )
          : null}
      </div>
      {liveOpen || running ? (
        <div className="route-extra" id={liveId}>
          <LiveShare titled />
        </div>
      ) : null}
      {qr ? <QrDialog url={shareableUrl()} onClose={() => setQr(false)} /> : null}
    </>
  );
}
