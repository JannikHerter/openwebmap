import {
  Accessibility,
  ArrowDown,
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
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  CircleQuestionMark,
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
  CodeXml,
  Coffee,
  Copy,
  CornerUpLeft,
  CornerUpRight,
  CreditCard,
  DoorOpen,
  Download,
  Eye,
  EyeOff,
  Flag,
  Footprints,
  Fuel,
  Gauge,
  Globe,
  Grid3x3,
  GripVertical,
  History,
  Hospital,
  House,
  Info,
  Landmark,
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
  Radio,
  RotateCw,
  Route,
  Satellite,
  Scooter,
  ScrollText,
  Search,
  Settings,
  Share2,
  Ship,
  ShoppingBag,
  ShoppingBasket,
  SoapDispenserDroplet,
  SquareParking,
  Star,
  Sun,
  Thermometer,
  Timer,
  Toilet,
  TrainFront,
  TrainFrontTunnel,
  TramFront,
  Trash2,
  TriangleAlert,
  Utensils,
  Volume2,
  VolumeX,
  Wifi,
  Wind,
  WindArrowDown,
  X,
} from "lucide-react";
import { custom } from "./customIcons.ts";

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
  scooter: Scooter,
  search: Search,
  settings: Settings,
  close: X,
  check: Check,
  question: CircleQuestionMark,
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
  eye: Eye,
  eyeOff: EyeOff,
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
  drugstore: SoapDispenserDroplet,
  bed: BedDouble,
  hospital: Hospital,
  edit: Pencil,
  trash: Trash2,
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
  plusCode: Grid3x3,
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
  air: Wind,
  wind: WindArrowDown,
  thermometer: Thermometer,
  card: CreditCard,
  mail: Mail,
  wikipedia: BookOpenText,
  menu: ScrollText,
  camera: Camera,
  "speed-sign": Gauge,
  landmark: Landmark,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  grip: GripVertical,
  live: Radio,
  refresh: RotateCw,
  embed: CodeXml,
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

/**
 * Arrows that point in reading order ("back", "next photo"): mirrored in a right-to-left UI.
 * Turn arrows aren't: a right turn stays a right turn.
 */
const FLIP_IN_RTL = new Set(["back", "chevron-left", "chevron-right"]);

export function Icon({
  name,
  size = 20,
  title,
  filled = false,
}: {
  name: string;
  size?: number;
  title?: string;
  /** Fill the outline (e.g. a star for "saved"). Lucide icons only. */
  filled?: boolean;
}) {
  const drawn = custom[name];
  if (drawn) return <CustomIcon paths={drawn} size={size} {...(title ? { title } : {})} />;
  const Component = icons[name] ?? MapPin;
  return (
    <Component
      className={FLIP_IN_RTL.has(name) ? "icon icon-flip-rtl" : "icon"}
      size={size}
      strokeWidth={1.75}
      {...(filled ? { fill: "currentColor" } : {})}
      aria-hidden={title ? undefined : true}
      {...(title ? { "aria-label": title, role: "img" } : {})}
    />
  );
}
