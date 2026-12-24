/** Where this script came from and what its address asked for. */
export interface Env {
  /** Our server: the map, search and routing come from where the script came from. */
  origin: string;
  /** Folder of the build's other files. */
  assets: string;
  language: string;
  region: string;
}

export const env: Env = {
  origin: "https://openwebmap.org",
  assets: "",
  language: "en",
  region: "",
};

const TEXTS = {
  en: {
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    fullscreen: "Toggle fullscreen view",
    close: "Close",
    map: "Map",
    terrain: "Terrain",
    ctrl: "Use ctrl + scroll to zoom the map",
    cmd: "Use ⌘ + scroll to zoom the map",
    touch: "Use two fingers to move the map",
    failed: "The map can't be shown here.",
    data: "Map data",
    toStart: "Head to the start",
    noStreetView: "No street-level photos here",
  },
  de: {
    zoomIn: "Vergrößern",
    zoomOut: "Verkleinern",
    fullscreen: "Vollbildansicht ein/aus",
    close: "Schließen",
    map: "Karte",
    terrain: "Gelände",
    ctrl: "Zum Zoomen Strg gedrückt halten und scrollen",
    cmd: "Zum Zoomen ⌘ gedrückt halten und scrollen",
    touch: "Karte mit zwei Fingern bewegen",
    failed: "Die Karte kann hier nicht angezeigt werden.",
    data: "Kartendaten",
    toStart: "Zum Startpunkt",
    noStreetView: "Hier gibt es keine Straßenfotos",
  },
  nl: {
    zoomIn: "Inzoomen",
    zoomOut: "Uitzoomen",
    fullscreen: "Volledig scherm aan/uit",
    close: "Sluiten",
    map: "Kaart",
    terrain: "Terrein",
    ctrl: "Gebruik Ctrl + scrollen om te zoomen",
    cmd: "Gebruik ⌘ + scrollen om te zoomen",
    touch: "Gebruik twee vingers om de kaart te verplaatsen",
    failed: "De kaart kan hier niet worden getoond.",
    data: "Kaartgegevens",
    toStart: "Ga naar het beginpunt",
    noStreetView: "Geen straatfoto's hier",
  },
  fr: {
    zoomIn: "Zoom avant",
    zoomOut: "Zoom arrière",
    fullscreen: "Passer en plein écran",
    close: "Fermer",
    map: "Plan",
    terrain: "Relief",
    ctrl: "Utilisez Ctrl + molette pour zoomer",
    cmd: "Utilisez ⌘ + molette pour zoomer",
    touch: "Utilisez deux doigts pour déplacer la carte",
    failed: "La carte ne peut pas être affichée ici.",
    data: "Données cartographiques",
    toStart: "Rejoindre le départ",
    noStreetView: "Pas de photos de rue ici",
  },
  tr: {
    zoomIn: "Yakınlaştır",
    zoomOut: "Uzaklaştır",
    fullscreen: "Tam ekranı aç/kapat",
    close: "Kapat",
    map: "Harita",
    terrain: "Arazi",
    ctrl: "Yakınlaştırmak için Ctrl + kaydırma kullanın",
    cmd: "Yakınlaştırmak için ⌘ + kaydırma kullanın",
    touch: "Haritayı iki parmakla hareket ettirin",
    failed: "Harita burada gösterilemiyor.",
    data: "Harita verileri",
    toStart: "Başlangıca gidin",
    noStreetView: "Burada sokak fotoğrafı yok",
  },
  ar: {
    zoomIn: "تكبير",
    zoomOut: "تصغير",
    fullscreen: "تبديل ملء الشاشة",
    close: "إغلاق",
    map: "خريطة",
    terrain: "تضاريس",
    ctrl: "استخدم Ctrl مع التمرير لتكبير الخريطة",
    cmd: "استخدم ⌘ مع التمرير لتكبير الخريطة",
    touch: "استخدم إصبعين لتحريك الخريطة",
    failed: "لا يمكن عرض الخريطة هنا.",
    data: "بيانات الخريطة",
    toStart: "اتجه إلى نقطة البداية",
    noStreetView: "لا توجد صور للشارع هنا",
  },
} as const;

export type TextKey = keyof (typeof TEXTS)["en"];

export function text(key: TextKey): string {
  const lang = env.language.slice(0, 2).toLowerCase();
  return (TEXTS[lang as keyof typeof TEXTS] ?? TEXTS.en)[key];
}

const told = new Set<string>();
/** Once per page: something a site asks for that we don't do, or do in another way. */
export function tell(message: string) {
  if (told.has(message)) return;
  told.add(message);
  console.warn(`OpenWebMap compat: ${message}`);
}
