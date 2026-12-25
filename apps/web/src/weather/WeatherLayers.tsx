import { useState } from "react";
import { lazyNamed } from "../lib/lazy.ts";
import { useMapLayers } from "../map/layers.ts";
import { ErrorBoundary } from "../ui/ErrorBoundary.tsx";

const RadarLayer = lazyNamed(() => import("./mapLayers.ts"), "RadarLayer");
const AirQualityLayer = lazyNamed(() => import("./mapLayers.ts"), "AirQualityLayer");

/** Rain radar and air quality: their code comes with the first, and stays to clear the map after it. */
export function WeatherLayers() {
  const [{ radar, air }] = useMapLayers();
  const [used, setUsed] = useState({ radar, air });
  if ((radar && !used.radar) || (air && !used.air))
    setUsed({ radar: radar || used.radar, air: air || used.air });
  return (
    <>
      <ErrorBoundary>{used.radar ? <RadarLayer /> : null}</ErrorBoundary>
      <ErrorBoundary>{used.air ? <AirQualityLayer /> : null}</ErrorBoundary>
    </>
  );
}

/** Someone reaches for the layer picker. */
export function preloadWeatherLayers() {
  void RadarLayer.preload();
  void AirQualityLayer.preload();
}
