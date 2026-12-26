/**
 * Dev-only page listing every icon (`/dev/icons.html` on the dev server). Not part of the
 * production build. Used to review the icon set at a glance, in light and dark.
 */
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { drawTrafficIcon, TRAFFIC_ICON_IDS } from "../traffic/icons.ts";
import { CATEGORIES } from "../ui/categories.ts";
import { ICON_NAMES, Icon } from "../ui/Icon.tsx";
import "../styles.css";

function TrafficIcon({ id }: { id: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const canvas = drawTrafficIcon(id, 96);
    if (canvas && ref.current) {
      canvas.style.width = "36px";
      canvas.style.height = "36px";
      ref.current.replaceChildren(canvas);
    }
  }, [id]);
  return <span ref={ref} />;
}

function Sheet({ theme }: { theme: "light" | "dark" }) {
  return (
    <section data-theme={theme} className={`sheet ${theme}`}>
      <h2>UI icons ({theme})</h2>
      <div className="grid">
        {ICON_NAMES.map((name) => (
          <figure key={name}>
            <Icon name={name} size={28} />
            <figcaption>{name}</figcaption>
          </figure>
        ))}
      </div>
      <h2>Category chips</h2>
      <div className="chips">
        {CATEGORIES.map((c) => (
          <span key={c.id} className="chip-button">
            <Icon name={c.icon} size={16} /> {c.label}
          </span>
        ))}
      </div>
      <h2>Travel modes</h2>
      <div className="modes" style={{ maxWidth: 380 }}>
        {(["car", "bike", "walk"] as const).map((m, i) => (
          <span key={m} className={i === 2 ? "mode active" : "mode"}>
            <Icon name={m} />
            <span>{m}</span>
          </span>
        ))}
      </div>
      <h2>Map traffic icons (canvas)</h2>
      <div className="grid">
        {TRAFFIC_ICON_IDS.map((id) => (
          <figure key={id}>
            <TrafficIcon id={id} />
            <figcaption>{id}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

const style = document.createElement("style");
style.textContent = `
  html, body, #root { overflow: auto; height: auto; }
  .sheet { padding: 20px 28px; background: var(--bg); color: var(--fg); }
  .sheet.dark { --bg:#101923; --bg-muted:#263747; --fg-muted:#afc0cf; --fg:#eff5fa; --bg-elevated:#1c2936; --border:#394c5d; --accent:#53dfae; --accent-soft:#163e38; --bg-hover:#304455; }
  .sheet h2 { font-size: 14px; margin: 18px 0 10px; color: var(--fg-muted, #888); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 10px; }
  figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px;
           border: 1px solid var(--border); border-radius: 10px; background: var(--bg-elevated); }
  figcaption { font-size: 11px; font-family: ui-monospace, monospace; }
`;
document.head.append(style);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <>
      <Sheet theme="light" />
      <Sheet theme="dark" />
    </>,
  );
}
