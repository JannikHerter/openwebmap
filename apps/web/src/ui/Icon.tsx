import {
  Accessibility,
  ArrowDownUp,
  ArrowLeft,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  BedDouble,
  Bike,
  Car,
  CircleDot,
  Clock,
  Coffee,
  Copy,
  CornerDownLeft,
  CornerDownRight,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Footprints,
  Fuel,
  Globe,
  Info,
  Layers,
  LocateFixed,
  type LucideIcon,
  MapPin,
  Merge,
  Minus,
  Navigation,
  Pencil,
  Phone,
  Pill,
  PlugZap,
  Plus,
  RotateCw,
  Route,
  Search,
  Share2,
  Ship,
  ShoppingBasket,
  SquareParking,
  Star,
  Sun,
  TriangleAlert,
  Undo2,
  Utensils,
  X,
} from "lucide-react";

/**
 * App icons. We use Lucide (https://lucide.dev, ISC licence) for a consistent, professionally
 * drawn set; only the icons listed here end up in the bundle. Components use names so the
 * mapping lives in one place.
 */
const icons: Record<string, LucideIcon> = {
  search: Search,
  close: X,
  back: ArrowLeft,
  directions: Route,
  car: Car,
  bike: Bike,
  walk: Footprints,
  swap: ArrowDownUp,
  plus: Plus,
  minus: Minus,
  locate: LocateFixed,
  layers: Layers,
  star: Star,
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
  edit: Pencil,
  warning: TriangleAlert,
  info: Info,
  navigation: Navigation,
  // maneuvers
  "arrow-straight": ArrowUp,
  "arrow-left": CornerUpLeft,
  "arrow-right": CornerUpRight,
  "arrow-slight-left": ArrowUpLeft,
  "arrow-slight-right": ArrowUpRight,
  "arrow-sharp-left": CornerDownLeft,
  "arrow-sharp-right": CornerDownRight,
  "arrow-uturn": Undo2,
  roundabout: RotateCw,
  arrive: Flag,
  depart: CircleDot,
  merge: Merge,
  ferry: Ship,
  sun: Sun,
  copy: Copy,
};

/** Lucide has no traffic light; drawn in the same style (24 grid, 2px round strokes). */
function TrafficLightIcon({ size }: { size: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="2" width="10" height="20" rx="3" />
      <circle cx="12" cy="7" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="12" cy="17" r="1.6" />
    </svg>
  );
}

export type IconName = keyof typeof icons | "traffic";

/** All icon names (for the dev icon sheet). */
export const ICON_NAMES: string[] = [...Object.keys(icons), "traffic"];

export function Icon({ name, size = 20, title }: { name: string; size?: number; title?: string }) {
  if (name === "traffic") return <TrafficLightIcon size={size} />;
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
