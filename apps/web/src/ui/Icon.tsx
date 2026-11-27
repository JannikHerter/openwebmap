import {
  Accessibility,
  ArrowDownUp,
  ArrowLeft,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  Banknote,
  BedDouble,
  BellRing,
  Bike,
  BookOpenText,
  Box,
  BriefcaseBusiness,
  BusFront,
  CableCar,
  CalendarCheck,
  Camera,
  Car,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudHail,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  CloudSunRain,
  Coffee,
  Copy,
  CornerUpLeft,
  CornerUpRight,
  CreditCard,
  DoorOpen,
  Download,
  Flag,
  Footprints,
  Fuel,
  Gauge,
  Globe,
  History,
  Hospital,
  House,
  Info,
  Layers,
  Leaf,
  LocateFixed,
  type LucideIcon,
  Mail,
  Mailbox,
  Map as MapIcon,
  MapPin,
  Merge,
  Minus,
  Mountain,
  Navigation,
  Navigation2,
  Pause,
  Pencil,
  Phone,
  Pill,
  Plane,
  Play,
  PlugZap,
  Plus,
  Printer,
  Route,
  Satellite,
  ScrollText,
  Search,
  Settings,
  Share2,
  Ship,
  ShoppingBag,
  ShoppingBasket,
  SquareParking,
  Star,
  Sun,
  Timer,
  Toilet,
  TrafficCone,
  TrainFront,
  TrainFrontTunnel,
  TramFront,
  TriangleAlert,
  Utensils,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from "lucide-react";

/**
 * App icons. We use Lucide (https://lucide.dev, ISC licence) for a consistent, professionally
 * drawn set; only the icons listed here end up in the bundle. Components use names so the
 * mapping lives in one place.
 */
const icons: Record<string, LucideIcon> = {
  hiking: Footprints,
  indoor: DoorOpen,
  history: History,
  alert: BellRing,
  eco: Gauge,
  "traffic-light": TrafficCone,
  scooter: Bike,
  search: Search,
  settings: Settings,
  close: X,
  back: ArrowLeft,
  directions: Route,
  car: Car,
  bike: Bike,
  walk: Footprints,
  // public transport (vehicle classes of transit legs and departures)
  transit: TrainFront,
  train: TrainFront,
  subway: TrainFrontTunnel,
  tram: TramFront,
  bus: BusFront,
  plane: Plane,
  cable: CableCar,
  swap: ArrowDownUp,
  plus: Plus,
  minus: Minus,
  locate: LocateFixed,
  layers: Layers,
  map: MapIcon,
  satellite: Satellite,
  mountain: Mountain,
  star: Star,
  // weather forecast (ForecastSky)
  "sky-clear": Sun,
  "sky-partly": CloudSun,
  "sky-cloudy": Cloud,
  "sky-fog": CloudFog,
  "sky-drizzle": CloudDrizzle,
  "sky-rain": CloudRain,
  "sky-sleet": CloudHail,
  "sky-snow": CloudSnow,
  "sky-showers": CloudSunRain,
  "sky-thunder": CloudLightning,
  home: House,
  work: BriefcaseBusiness,
  share: Share2,
  phone: Phone,
  globe: Globe,
  clock: Clock,
  wheelchair: Accessibility,
  pin: MapPin,
  food: Utensils,
  cafe: Coffee,
  cart: ShoppingBasket,
  fuel: Fuel,
  charging: PlugZap,
  parking: SquareParking,
  pharmacy: Pill,
  bed: BedDouble,
  hospital: Hospital,
  edit: Pencil,
  warning: TriangleAlert,
  info: Info,
  navigation: Navigation,
  north: Navigation2,
  reach: Timer,
  download: Download,
  print: Printer,
  cube: Box,
  // maneuvers
  "arrow-straight": ArrowUp,
  "arrow-left": CornerUpLeft,
  "arrow-right": CornerUpRight,
  "arrow-slight-left": ArrowUpLeft,
  "arrow-slight-right": ArrowUpRight,
  arrive: Flag,
  depart: CircleDot,
  merge: Merge,
  ferry: Ship,
  sun: Sun,
  copy: Copy,
  leaf: Leaf,
  bag: ShoppingBag,
  calendar: CalendarCheck,
  wifi: Wifi,
  play: Play,
  atm: Banknote,
  toilets: Toilet,
  post: Mailbox,
  volume: Volume2,
  "volume-off": VolumeX,
  pause: Pause,
  rain: CloudRain,
  card: CreditCard,
  mail: Mail,
  wikipedia: BookOpenText,
  menu: ScrollText,
  camera: Camera,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
};

/**
 * Icons Lucide doesn't have, drawn on the same 24-unit grid with the same round strokes.
 * Each entry is a list of paths; `faded` paths are drawn at reduced opacity (e.g. the branch
 * not taken at a fork). Maneuver geometry follows the Codex icon review (2026-11-20).
 */
const custom: Record<string, Array<{ d: string; faded?: boolean; filled?: boolean }>> = {
  // contour lines: nested closed isolines around a summit
  contours: [
    {
      d: "M3.5 14.5c0-5 4.2-9.5 9.5-9.5 4.6 0 7.5 3 7.5 6.5 0 4.3-3.9 8.5-9.5 8.5-4.4 0-7.5-1.7-7.5-5.5z",
    },
    {
      d: "M7.5 14c0-2.8 2.3-5 5.2-5 2.3 0 3.8 1.4 3.8 3.2 0 2.3-2 4.3-4.9 4.3-2.4 0-4.1-.8-4.1-2.5z",
    },
    { d: "M12 12.6h.01", filled: true },
  ],
  // traffic light: housing + three filled lamps
  traffic: [
    { d: "M10 2h4a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z" },
    { d: "M12 5.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
    { d: "M12 10.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
    { d: "M12 15.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
  ],
  // u-turns: enter from below, hairpin over the top, arrow pointing back down
  "uturn-left": [{ d: "M19 21V9a7 7 0 0 0-14 0v10" }, { d: "M2 16l3 3 3-3" }],
  "uturn-right": [{ d: "M5 21V9a7 7 0 0 1 14 0v10" }, { d: "M16 16l3 3 3-3" }],
  // sharp turns: enter from below, turn back down-sideways
  "arrow-sharp-left": [{ d: "M17 21V6L5 17" }, { d: "M5 10v7h7" }],
  "arrow-sharp-right": [{ d: "M7 21V6l12 11" }, { d: "M19 10v7h-7" }],
  // roundabout (counter-clockwise for right-hand traffic): enter from below, arc around
  // (via right, top, left) with the arrow showing the direction of travel
  "roundabout-enter": [{ d: "M12 21v-5A6 6 0 1 0 6 10" }, { d: "M3 7l3 3 3-3" }],
  // leave the roundabout: from below a quarter around and out to the right; rest of the ring faded
  "roundabout-exit": [
    { d: "M18 10A6 6 0 1 0 12 16", faded: true },
    { d: "M12 21v-5A6 6 0 0 0 18 10h4" },
    { d: "M19 7l3 3-3 3" },
  ],
  // merges: a lane joins the main stem
  "merge-right": [
    { d: "M5 21c0-6 10-6 10-11V3" },
    { d: "M11 7l4-4 4 4" },
    { d: "M15 21v-8", faded: true },
  ],
  "merge-left": [
    { d: "M19 21c0-6-10-6-10-11V3" },
    { d: "M5 7l4-4 4 4" },
    { d: "M9 21v-8", faded: true },
  ],
  // forks: shared stem, arrow only on the branch to take
  "keep-right": [
    { d: "M12 21v-8" },
    { d: "M12 13L5 5", faded: true },
    { d: "M12 13l7-8" },
    { d: "M14 5h5v5" },
  ],
  "keep-left": [
    { d: "M12 21v-8" },
    { d: "M12 13l7-8", faded: true },
    { d: "M12 13L5 5" },
    { d: "M5 10V5h5" },
  ],
};

function CustomIcon({
  paths,
  size,
  title,
}: {
  paths: (typeof custom)[string];
  size: number;
  title?: string;
}) {
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: decorative (aria-hidden) unless a title is given, then labelled via aria-label
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      {...(title ? { "aria-label": title, role: "img" } : {})}
    >
      {paths.map((p) => (
        <path
          key={p.d}
          d={p.d}
          {...(p.faded ? { opacity: 0.4 } : {})}
          {...(p.filled ? { fill: "currentColor", stroke: "none" } : {})}
        />
      ))}
    </svg>
  );
}

export type IconName = keyof typeof icons | keyof typeof custom;

/** All icon names (for the dev icon sheet). */
export const ICON_NAMES: string[] = [...Object.keys(icons), ...Object.keys(custom)];

export function Icon({ name, size = 20, title }: { name: string; size?: number; title?: string }) {
  const drawn = custom[name];
  if (drawn) return <CustomIcon paths={drawn} size={size} {...(title ? { title } : {})} />;
  const Component = icons[name] ?? MapPin;
  return (
    <Component
      className="icon"
      size={size}
      strokeWidth={1.75}
      aria-hidden={title ? undefined : true}
      {...(title ? { "aria-label": title, role: "img" } : {})}
    />
  );
}
