import { memo, useState } from "react";
import { createPortal } from "react-dom";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { speechLanguage, t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { withOneLanguage } from "../nav/wording.ts";
import { Icon } from "../ui/Icon.tsx";
import { isArrival, maneuverIcon } from "./maneuvers.ts";
import { TurnPreview } from "./TurnPreview.tsx";
import type { Route } from "./valhalla.ts";
import type { LegLabel } from "./Waypoints.tsx";

/** How far below the top of the panel's scrolled part an element is. */
function topInList(el: Element): number {
  const list = el.closest(".panel-body");
  return el.getBoundingClientRect().top - (list?.getBoundingClientRect().top ?? 0);
}

function Arrival({ leg }: { leg: LegLabel | undefined }) {
  if (!leg) return null;
  return (
    <span className="arrival">
      <strong>
        <bdi>{leg.destination}</bdi>
      </strong>
      {leg.durationFrom ? <span className="leg-duration">{leg.durationFrom}</span> : null}
    </span>
  );
}

// Road labels, traffic and mode times update separately. The instructions stay the same.
export const ManeuverList = memo(function ManeuverList({
  maneuvers,
  shape,
  legs,
}: Pick<Route, "maneuvers" | "shape"> & { legs: LegLabel[] }) {
  const { formatManeuverDistance } = useDistances();
  const map = useMap();
  const [preview, setPreview] = useState<{
    index: number;
    button: HTMLButtonElement;
    top: number;
    panel: Element;
    maneuvers: Route["maneuvers"];
  }>();
  if (preview && preview.maneuvers !== maneuvers) setPreview(undefined);
  return (
    <>
      <ol className="maneuvers">
        {maneuvers.map((m, index) => (
          <li key={`${m.beginShapeIndex}-${m.endShapeIndex}-${m.type}`}>
            <button
              type="button"
              disabled={!map || !shape[m.beginShapeIndex]}
              onClick={(event) => {
                const button = event.currentTarget;
                const panel = button.closest(".directions-panel");
                const top = topInList(button);
                if (panel) setPreview({ index, button, top, panel, maneuvers });
              }}
            >
              <Icon name={maneuverIcon(m)} />
              <span>
                {/* Valhalla's language, English in an Arabic UI: its own direction */}
                <bdi lang={speechLanguage}>
                  {withOneLanguage(m.instruction, m.streetNames, speechLanguage)}
                </bdi>
                {isArrival(m.type) ? <Arrival leg={legs[(m.stop ?? legs.length) - 1]} /> : null}
                {m.sign?.exitNumber || m.sign?.branch.length ? (
                  <span className="maneuver-sign">
                    {m.sign.exitNumber ? (
                      <span className="exit-number">
                        {t("exitNumber", { n: m.sign.exitNumber })}
                      </span>
                    ) : null}
                    {m.sign.branch.map((b) => (
                      <span key={b} className="road-shield">
                        {b}
                      </span>
                    ))}
                  </span>
                ) : null}
                {m.lengthM > 0 ? (
                  <span className="muted">{formatManeuverDistance(m.lengthM)}</span>
                ) : null}
              </span>
              <Icon name="chevron-right" size={16} />
            </button>
          </li>
        ))}
      </ol>
      {preview &&
        map &&
        createPortal(
          <TurnPreview
            map={map}
            shape={shape}
            maneuvers={maneuvers}
            initial={preview.index}
            onClose={() => {
              setPreview(undefined);
              requestAnimationFrame(() => {
                // Alternatives found meanwhile push the hidden list down: put the row back.
                const { button, top } = preview;
                button.closest(".panel-body")?.scrollBy(0, topInList(button) - top);
                button.focus({ preventScroll: true });
              });
            }}
          />,
          preview.panel,
        )}
    </>
  );
});
