import { isCoarserTile } from "@openwebmap/shared/coarser-tile";
import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { isDark } from "../lib/theme.ts";
import { createMap, loadGl } from "../map/gl.ts";
import { coarserInstead } from "../map/pmtiles.ts";
import { BASEMAP_SOURCE, buildStyle, SHIELD_TILES_SOURCE } from "../map/style.ts";
import { Icon } from "../ui/Icon.tsx";
import "./coverage.css";
import { type OfflineArea, savedArchive } from "./offline.ts";
import { glyphRequest } from "./savedMap.ts";

/** Leave the main map's camera, layers and URL alone while inspecting a download. */
export function CoverageDialog({ area, onClose }: { area: OfflineArea; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  // Any change to the list of saved areas makes new objects: don't start the map over for one.
  const [saved] = useState(area);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    let closed = false;
    let cleanup: (() => void) | undefined;
    const start = async () => {
      const gl = await loadGl();
      if (closed) return;
      const style = buildStyle({
        base: "map",
        dark: isDark(),
        terrain: false,
        terrain3d: false,
        lite: true,
      });
      const archives = new Map([
        [BASEMAP_SOURCE, savedArchive(saved, "basemap")],
        [SHIELD_TILES_SOURCE, savedArchive(saved, "shields")],
      ]);
      // Use only the two archives saved by saveArea. Keep the basemap's attribution.
      for (const [id, source] of Object.entries(style.sources)) {
        if (!archives.has(id) || source.type !== "vector") {
          delete style.sources[id];
          continue;
        }
        delete source.url;
        source.tiles = [`owm-saved://${id}/{z}/{x}/{y}`];
        source.bounds = saved.bbox;
        source.minzoom = saved.minZoom;
        source.maxzoom = saved.maxZoom;
        source.sparse = true;
      }
      style.layers = style.layers.filter(
        (layer) => !("source" in layer) || archives.has(layer.source),
      );
      const map = createMap({
        container: el,
        transformRequest: (url, type) => glyphRequest(url, type, true),
        bounds: saved.bbox,
        fitBoundsOptions: { padding: 28 },
        attributionControl: { compact: true },
        locale: {
          "AttributionControl.ToggleAttribution": t("toggleAttribution"),
          "Map.Title": t("map"),
        },
        renderWorldCopies: false,
        dragRotate: false,
        maxPitch: 0,
      });
      cleanup = () => {
        map.remove();
        gl.removeProtocol("owm-saved");
      };
      gl.addProtocol("owm-saved", async ({ url }, { signal }) => {
        // Older browsers' URL() finds no host in a custom scheme.
        const [id = "", z, x, y] = url.slice("owm-saved://".length).split("/");
        try {
          const tile = await archives.get(id)?.getZxy(Number(z), Number(x), Number(y), signal);
          if (tile && isCoarserTile(new Uint8Array(tile.data))) throw coarserInstead();
          return { data: tile?.data ?? new ArrayBuffer(0) };
        } catch (error) {
          if ((error as { status?: number }).status === 404) throw error;
          // Downloads made before shields had their own archive only contain the basemap.
          if (id === SHIELD_TILES_SOURCE) return { data: new ArrayBuffer(0) };
          if (!closed && !signal.aborted) setFailed(true);
          throw error;
        }
      });
      map.setStyle(style);
      map.setMinZoom(Math.min(map.getZoom(), saved.minZoom));
      map.touchZoomRotate.disableRotation();
      map.keyboard.disableRotation();
      // The selected rectangle stays the same even though the edge tiles extend past it.
      const outline = document.createElement("div");
      outline.className = "offline-outline";
      map.getCanvasContainer().append(outline);
      const [west, south, east, north] = saved.bbox;
      const project = () => {
        const a = map.project([west, north]);
        const b = map.project([east, south]);
        outline.style.transform = `translate(${a.x}px, ${a.y}px)`;
        outline.style.width = `${b.x - a.x}px`;
        outline.style.height = `${b.y - a.y}px`;
      };
      project();
      map.on("move", project);
      map.on("resize", project);
    };
    void start().catch(() => {
      if (!closed) setFailed(true);
    });
    return () => {
      closed = true;
      cleanup?.();
    };
  }, [saved]);

  return (
    <dialog ref={dialog} className="offline-coverage" aria-label={area.name} onClose={onClose}>
      <header>
        <h2>
          <bdi>{area.name}</bdi>
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </header>
      <div ref={container} className="offline-preview" />
      {failed ? (
        <p role="alert">{t("tilesUnavailable")}</p>
      ) : (
        <p>{t("offlineOutline", { min: area.minZoom, max: area.maxZoom })}</p>
      )}
    </dialog>
  );
}
