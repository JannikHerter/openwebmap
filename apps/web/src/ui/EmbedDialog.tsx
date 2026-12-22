import { useEffect, useMemo, useRef, useState } from "react";
import {
  clampEmbedSize,
  EMBED_SIZES,
  type EmbedSize,
  type EmbedTheme,
  embedSnippet,
  embedUrl,
} from "../embed/params.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import "./embedDialog.css";

type SizeChoice = EmbedSize | "custom";

const SIZE_LABELS = {
  small: "embedSmall",
  medium: "embedMedium",
  large: "embedLarge",
  custom: "embedCustom",
} as const;

/**
 * "Embed": the HTML that puts this place or trip on another website as a map (src/embed/),
 * in a size and colour scheme of the site owner's choice, with a live preview.
 */
export function EmbedDialog({
  appUrl,
  shape,
  title,
  onClose,
}: {
  /** The place's or trip's link in the app (shareUrl, shareableUrl). */
  appUrl: string;
  /** A route's line, drawn in the embed without asking the router. */
  shape?: LngLat[];
  /** What the map shows, for the frame's title (screen readers). */
  title: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [size, setSize] = useState<SizeChoice>("medium");
  const [custom, setCustom] = useState<{ width: number; height: number }>(EMBED_SIZES.medium);
  const [theme, setTheme] = useState<EmbedTheme | "">("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const { width, height } = size === "custom" ? custom : EMBED_SIZES[size];
  const src = useMemo(
    () => embedUrl(appUrl, { ...(shape ? { shape } : {}), theme: theme || undefined }),
    [appUrl, shape, theme],
  );
  const snippet = embedSnippet({ src, width, height, title: t("embedTitle", { name: title }) });

  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // copying not allowed here: the text field is selected for copying by hand
      const field = ref.current?.querySelector("textarea");
      field?.focus();
      field?.select();
    }
  };

  const setCustomSide = (side: "width" | "height", value: string) =>
    setCustom((prev) => ({ ...prev, [side]: clampEmbedSize(Number(value), prev[side]) }));

  return (
    <dialog
      ref={ref}
      className="embed-dialog"
      aria-label={t("embedMap")}
      onClose={onClose}
      onClick={(e) => {
        // click on the backdrop closes
        if (e.target === ref.current) ref.current?.close();
      }}
      onKeyDown={() => {}}
    >
      <h2>{t("embedMap")}</h2>
      <fieldset className="embed-options">
        <legend>{t("embedSize")}</legend>
        <div className="embed-sizes">
          {(["small", "medium", "large", "custom"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              className={`chip-button${size === choice ? " active" : ""}`}
              aria-pressed={size === choice}
              onClick={() => {
                // a custom size starts from the one chosen so far
                if (choice === "custom" && size !== "custom") setCustom(EMBED_SIZES[size]);
                setSize(choice);
              }}
            >
              {t(SIZE_LABELS[choice])}
              {choice === "custom" ? null : (
                <span className="muted">
                  {" "}
                  {/* width × height, also in Arabic (bidi would show 450×600) */}
                  <bdi dir="ltr">
                    {EMBED_SIZES[choice].width}×{EMBED_SIZES[choice].height}
                  </bdi>
                </span>
              )}
            </button>
          ))}
        </div>
        {size === "custom" ? (
          <div className="embed-custom">
            <label>
              {t("embedWidth")}
              <input
                type="number"
                min={150}
                max={1920}
                defaultValue={custom.width}
                onChange={(e) => setCustomSide("width", e.target.value)}
                // what the snippet uses (out of range or empty: limited or the last value)
                onBlur={(e) => {
                  e.target.value = String(custom.width);
                }}
              />
            </label>
            <label>
              {t("embedHeight")}
              <input
                type="number"
                min={150}
                max={1920}
                defaultValue={custom.height}
                onChange={(e) => setCustomSide("height", e.target.value)}
                // what the snippet uses (out of range or empty: limited or the last value)
                onBlur={(e) => {
                  e.target.value = String(custom.height);
                }}
              />
            </label>
          </div>
        ) : null}
      </fieldset>
      <label className="embed-theme">
        {t("embedColors")}
        <select value={theme} onChange={(e) => setTheme(e.target.value as EmbedTheme | "")}>
          <option value="">{t("embedColorsAuto")}</option>
          <option value="light">{t("themeLight")}</option>
          <option value="dark">{t("themeDark")}</option>
        </select>
      </label>
      <div className="embed-preview" style={{ aspectRatio: `${width} / ${height}` }}>
        <iframe src={src} title={t("embedPreview")} loading="lazy" />
      </div>
      <label className="embed-code">
        {t("embedCode")}
        {/* HTML reads left to right, also in an Arabic UI */}
        <textarea readOnly dir="ltr" rows={4} value={snippet} onFocus={(e) => e.target.select()} />
      </label>
      <p className="dialog-note">{t("embedHint")}</p>
      <div className="report-actions">
        <button type="button" className="link-button" onClick={() => ref.current?.close()}>
          {t("close")}
        </button>
        <button type="button" className="action primary" onClick={() => void copy()}>
          <span>{copied ? t("htmlCopied") : t("copyHtml")}</span>
        </button>
      </div>
    </dialog>
  );
}
