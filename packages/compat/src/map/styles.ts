/** One rule of `styles` (`google.maps.MapTypeStyle`). */
export interface MapStyleRule {
  featureType?: string | null;
  elementType?: string | null;
  stylers?: Array<Record<string, unknown>> | null;
}
