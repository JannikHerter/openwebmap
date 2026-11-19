/** Small hand-drawn stroke icon set (24×24, currentColor). */
const paths: Record<string, string> = {
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M20 20l-4-4",
  close: "M6 6l12 12 M18 6L6 18",
  back: "M15 5l-7 7 7 7",
  directions: "M12 3l9 9-9 9-9-9z M9 13v-2h5 M12 9l2 2-2 2",
  car: "M5 16v3 M19 16v3 M3 16h18v-4l-2-5H5l-2 5z M7 13h.01 M17 13h.01",
  bike: "M5.5 17.5a3 3 0 1 0 0-.01z M18.5 17.5a3 3 0 1 0 0-.01z M5.5 17.5L9 10h6l3.5 7.5 M9 10l3 7.5 M15 10l-1-3h-2",
  walk: "M13 4.5a1.5 1.5 0 1 0 0-.01z M10 21l2-6 3 3v3 M7 12l3-4 4 1 2 3 M12 15l-1-6",
  swap: "M7 4v16 M3 8l4-4 4 4 M17 20V4 M13 16l4 4 4-4",
  plus: "M12 5v14 M5 12h14",
  minus: "M5 12h14",
  locate:
    "M12 2v3 M12 19v3 M2 12h3 M19 12h3 M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12z M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4z",
  layers: "M12 3l9 5-9 5-9-5z M3 13l9 5 9-5",
  traffic: "M8 2h8v20H8z M12 6h.01 M12 12h.01 M12 18h.01",
  star: "M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z",
  share:
    "M18 5a2 2 0 1 0 0-.01z M6 12a2 2 0 1 0 0-.01z M18 19a2 2 0 1 0 0-.01z M8 13l8 4 M16 7l-8 4",
  phone:
    "M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z",
  globe: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 7v5l3 2",
  wheelchair: "M12 4a1.5 1.5 0 1 0 0-.01z M10 8v6h6l2 5 M10 11h5 M8 12a5 5 0 1 0 7 6",
  pin: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z M12 6.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z",
  food: "M7 3v8 M5 3v5a2 2 0 0 0 4 0V3 M7 11v10 M17 3c-2 0-3 3-3 7h3v11",
  cafe: "M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z M17 10h1a3 3 0 0 1 0 6h-1 M8 3v3 M12 3v3",
  cart: "M3 4h2l2.5 11h11L21 7H6 M9 19.5a1 1 0 1 0 0-.01z M18 19.5a1 1 0 1 0 0-.01z",
  fuel: "M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16 M3 21h12 M4 10h10 M14 8l3 3v6a1.5 1.5 0 0 0 3 0V8l-3-3",
  charging: "M13 2L5 14h6l-1 8 8-12h-6z",
  parking: "M5 3h14v18H5z M10 17V7h3a3 3 0 0 1 0 6h-3",
  pharmacy: "M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z",
  bed: "M3 18V6 M3 14h18v4 M21 14v-2a3 3 0 0 0-3-3h-7v5 M7 11a1.5 1.5 0 1 0 0-.01z",
  edit: "M4 20h4L19 9l-4-4L4 16z M14 6l4 4",
  warning: "M12 3l10 18H2z M12 10v4 M12 17h.01",
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 11v5 M12 8h.01",
  navigation: "M12 2l7 19-7-4-7 4z",
  "arrow-straight": "M12 20V5 M6 11l6-6 6 6",
  "arrow-left": "M17 20v-6a4 4 0 0 0-4-4H5 M9 6l-4 4 4 4",
  "arrow-right": "M7 20v-6a4 4 0 0 1 4-4h8 M15 6l4 4-4 4",
  "arrow-slight-left": "M15 20v-6L8 7 M8 13V7h6",
  "arrow-slight-right": "M9 20v-6l7-7 M16 13V7h-6",
  "arrow-sharp-left": "M15 4v8l-8 8 M7 13v7h7",
  "arrow-sharp-right": "M9 4v8l8 8 M17 13v7h-7",
  "arrow-uturn": "M8 20V9a4 4 0 0 1 8 0v4 M12 10l4 4 4-4",
  roundabout: "M12 7a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 15v6 M15 8l4-4 M15 4h4v4",
  arrive: "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z M9.5 9l2 2 3.5-3.5",
  depart: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v4",
  merge: "M7 20v-5l5-5V4 M17 20v-5l-5-5 M8 7l4-4 4 4",
  ferry: "M3 17c2 2 4 2 6 0s4-2 6 0 4 2 6 0 M5 14l1-6h12l1 6 M9 8V5h6v3",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2",
  copy: "M8 8h12v12H8z M4 16V4h12",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 20, title }: { name: string; size?: number; title?: string }) {
  const d = paths[name] ?? paths.pin;
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: decorative icons are aria-hidden; a title is rendered when given
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
    >
      {title ? <title>{title}</title> : null}
      <path d={d} />
    </svg>
  );
}
