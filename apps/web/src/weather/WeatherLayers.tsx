import { type ReactNode, useState } from "react";
import { lazyNamed } from "../lib/lazy.ts";
import { useMapLayers } from "../map/layers.ts";
import { ErrorBoundary } from "../ui/ErrorBoundary.tsx";

const RadarLayer = lazyNamed(() => import("./mapLayers.ts"), "RadarLayer");
const AirQualityLayer = lazyNamed(() => import("./mapLayers.ts"), "AirQualityLayer");
const WarningsLayer = lazyNamed(() => import("./mapLayers.ts"), "WarningsLayer");

/** Rain radar, air quality and weather warnings: their code comes with the first use. */
export function WeatherLayers() {
  const [{ radar, air, warnings }] = useMapLayers();
  return (
    <>
      <OnceUsed on={radar}>
        <RadarLayer />
      </OnceUsed>
      <OnceUsed on={air}>
        <AirQualityLayer />
      </OnceUsed>
      <OnceUsed on={warnings}>
        <WarningsLayer />
      </OnceUsed>
    </>
  );
}

/**
 * A layer from its first use on: it stays when it is switched off, to clear the map. If its code
 * couldn't be loaded, switching it off takes the message away and switching it on tries again.
 */
function OnceUsed({ on, children }: { on: boolean; children: ReactNode }) {
  const [used, setUsed] = useState(on);
  const [failed, setFailed] = useState(false);
  if (on !== used && (on || failed)) {
    setUsed(on);
    setFailed(false);
  }
  return used ? <ErrorBoundary onFail={() => setFailed(true)}>{children}</ErrorBoundary> : null;
}

/** Someone reaches for the layer picker, or the map is drawn and the browser idle. */
export function preloadWeatherLayers() {
  void RadarLayer.preload();
  void AirQualityLayer.preload();
  void WarningsLayer.preload();
}
