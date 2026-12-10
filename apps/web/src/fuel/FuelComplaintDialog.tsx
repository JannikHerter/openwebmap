import type { FuelComplaint, FuelComplaintType, FuelStation } from "@openwebmap/shared";
import { useEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { FUEL_LABELS } from "./fuel.ts";

/** What can be wrong, in MTS-K's complaint types (the prices it publishes, the master data). */
const PRICE_TYPES = [
  ["wrongPriceE10", FUEL_LABELS.e10],
  ["wrongPriceE5", FUEL_LABELS.e5],
  ["wrongPriceDiesel", FUEL_LABELS.diesel],
] as const;
const TEXT_TYPES: ReadonlyArray<readonly [FuelComplaintType, MessageKey]> = [
  ["wrongPetrolStationName", "fuelReportName"],
  ["wrongPetrolStationBrand", "fuelReportBrand"],
  ["wrongPetrolStationStreet", "fuelReportStreet"],
  ["wrongPetrolStationHouseNumber", "fuelReportHouseNumber"],
  ["wrongPetrolStationPostcode", "fuelReportPostcode"],
  ["wrongPetrolStationPlace", "fuelReportPlace"],
];

/** "1,749" or "1.749" → 1.749; undefined for anything that isn't a pump price. */
export function parsePumpPrice(value: string): number | undefined {
  const n = Number(value.trim().replace(",", "."));
  return value.trim() && n >= 0.2 && n <= 5 ? n : undefined;
}

type Status = "idle" | "sending" | "sent" | "failed" | "too-many";

/**
 * "Report wrong data" at a station with MTS-K prices: the complaints office § 7 MTSKraftV asks
 * of us. Saved by the places service for MTS-K's weekly upload; nothing about the sender.
 */
export function FuelComplaintDialog({
  station,
  onClose,
}: {
  station: FuelStation;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<FuelComplaintType>("wrongPriceE10");
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<Status>("idle");

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const isPrice = type.startsWith("wrongPrice");
  const price = isPrice ? parsePumpPrice(value) : undefined;
  const text = value.replace(/\s+/g, " ").trim();
  const ready = isPrice ? price !== undefined : text.length > 0;
  const close = () => ref.current?.close();

  const send = async () => {
    const body: FuelComplaint = isPrice
      ? { station: station.id, type, ...(price !== undefined ? { price } : {}) }
      : { station: station.id, type, text };
    setStatus("sending");
    try {
      const res = await fetch("/api/places/v1/fuel/complaints", {
        method: "POST",
        signal: withTimeout(),
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setStatus(res.ok ? "sent" : res.status === 429 ? "too-many" : "failed");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <dialog ref={ref} className="report-dialog" aria-label={t("fuelReport")} onClose={onClose}>
      <h2>{t("fuelReport")}</h2>
      <p className="muted">{[station.name, station.address].filter(Boolean).join(", ")}</p>
      {status === "sent" ? (
        <>
          <p role="status">{t("fuelReportSent")}</p>
          <button type="button" className="action primary" onClick={close}>
            {t("close")}
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void send();
          }}
        >
          <label className="report-text">
            {t("fuelReportWhat")}
            <select
              value={type}
              onChange={(e) => {
                setType(e.target.value as FuelComplaintType);
                setValue("");
              }}
            >
              {PRICE_TYPES.map(([id, fuel]) => (
                <option key={id} value={id}>
                  {t("fuelReportPrice", { fuel })}
                </option>
              ))}
              {TEXT_TYPES.map(([id, label]) => (
                <option key={id} value={id}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
          <label className="report-text">
            {isPrice ? t("fuelReportPriceSeen") : t("fuelReportCorrect")}
            <input
              type="text"
              inputMode={isPrice ? "decimal" : "text"}
              maxLength={120}
              required
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <p className="dialog-note">{t("fuelReportHint")}</p>
          {status === "failed" || status === "too-many" ? (
            <p className="status error">
              {t(status === "too-many" ? "fuelReportTooMany" : "fuelReportFailed")}
            </p>
          ) : null}
          <div className="report-actions">
            <button type="button" className="link-button" onClick={close}>
              {t("cancel")}
            </button>
            <button
              type="submit"
              className="action primary"
              disabled={status === "sending" || !ready}
            >
              {status === "sending" ? t("reportSending") : t("fuelReportSend")}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
