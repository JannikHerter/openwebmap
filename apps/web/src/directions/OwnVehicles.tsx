import { type FormEvent, useEffect, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useDispatch } from "../state.tsx";
import {
  type EvPlug,
  type RouteOptions,
  TRUCK_HEIGHT,
  TRUCK_WEIGHT,
  type Vehicle,
} from "./valhalla.ts";
import { anyVehicle } from "./vehicleDefaults.ts";
import { type OwnVehicle, useVehicles, vehicleOptions } from "./vehicles.ts";

const PLUGS: Array<{ id: EvPlug; label: MessageKey }> = [
  { id: "ccs", label: "plugCcs" },
  { id: "type2", label: "plugType2" },
  { id: "chademo", label: "plugChademo" },
];

const FUELS: Array<{ id: OwnVehicle["fuel"]; label: MessageKey }> = [
  { id: "petrol", label: "enginePetrol" },
  { id: "diesel", label: "engineDiesel" },
  { id: "hybrid", label: "engineHybrid" },
  { id: "electric", label: "engineElectric" },
];

type Kinds = Array<{ id: Vehicle; label: MessageKey }>;

/** Which vehicle: one of the user's own (`own`: the chosen one), or any of a kind. */
export function VehicleField({
  options,
  own,
  kinds,
}: {
  options: RouteOptions;
  own: OwnVehicle | undefined;
  kinds: Kinds;
}) {
  const dispatch = useDispatch();
  const [vehicles, setVehicles] = useVehicles();
  const [editing, setEditing] = useState<OwnVehicle>();
  const choose = (o: Partial<RouteOptions>, edited?: string) =>
    dispatch({ type: "setOptions", options: o, edited });
  /** Starts from what is set now, so that nothing has to be typed twice. */
  const blank = (): OwnVehicle => ({
    id: `v${Date.now().toString(36)}`,
    name: "",
    kind: options.vehicle,
    fuel: options.evRangeKm ? "electric" : options.carFuel,
    rangeKm: options.evRangeKm,
    batteryKwh: options.evBatteryKwh,
    maxKw: options.evMaxKw,
    plugs: options.evPlugs,
    heightM: options.truckHeightM ?? 4,
    weightT: options.truckWeightT ?? 18,
  });
  return (
    <>
      <label className="select-row">
        {t("vehicle")}
        <select
          value={own?.id ?? options.vehicle}
          onChange={({ currentTarget: { value } }) => {
            const chosen = vehicles.find((v) => v.id === value);
            choose(chosen ? vehicleOptions(chosen) : anyVehicle(value as Vehicle));
          }}
        >
          {vehicles.length ? (
            <optgroup label={t("ownVehicles")}>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {kinds.map((k) => (
            <option key={k.id} value={k.id}>
              {t(k.label)}
            </option>
          ))}
        </select>
      </label>
      <div className="own-vehicle-actions">
        {own ? (
          <button type="button" className="link-button" onClick={() => setEditing(own)}>
            {t("changeVehicle", { name: own.name })}
          </button>
        ) : null}
        <button type="button" className="link-button" onClick={() => setEditing(blank())}>
          {t("addVehicle")}
        </button>
      </div>
      {editing ? (
        <VehicleDialog
          vehicle={editing}
          kinds={kinds}
          onClose={() => setEditing(undefined)}
          onSave={(v) => {
            setVehicles((all) =>
              all.some((o) => o.id === v.id)
                ? all.map((o) => (o.id === v.id ? v : o))
                : [...all, v],
            );
            choose(vehicleOptions(v), v.id);
          }}
          onDelete={
            vehicles.some((v) => v.id === editing.id)
              ? () => {
                  setVehicles((all) => all.filter((v) => v.id !== editing.id));
                  choose(anyVehicle(editing.kind), editing.id);
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

function VehicleDialog({
  vehicle,
  kinds,
  onSave,
  onDelete,
  onClose,
}: {
  vehicle: OwnVehicle;
  kinds: Kinds;
  onSave: (vehicle: OwnVehicle) => void;
  onDelete: (() => void) | undefined;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { kmPerUnit, symbol } = useDistances();
  const [kind, setKind] = useState(vehicle.kind);
  const [fuel, setFuel] = useState(vehicle.fuel);
  const [plugs, setPlugs] = useState(vehicle.plugs);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  const range = Math.round(vehicle.rangeKm / kmPerUnit);
  const electric = kind === "car" && fuel === "electric";

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    // a field that isn't shown for this kind keeps what it had
    const number = (key: string, before: number) =>
      form.has(key) ? Number(form.get(key)) : before;
    const typed = number("range", range);
    onSave({
      ...vehicle,
      name: String(form.get("name")).trim(),
      kind,
      fuel,
      plugs,
      // the shown, rounded miles again keep the exact range
      rangeKm: typed === range ? vehicle.rangeKm : Math.round(typed * kmPerUnit),
      batteryKwh: number("battery", vehicle.batteryKwh),
      maxKw: number("maxKw", vehicle.maxKw),
      heightM: number("height", vehicle.heightM),
      weightT: number("weight", vehicle.weightT),
    });
    onClose();
  };

  const field = (
    name: string,
    label: string,
    value: number,
    { min, max }: { min: number; max: number },
    required = true,
  ) => (
    <label className="select-row">
      {label}
      <input
        name={name}
        type="number"
        inputMode="decimal"
        step="any"
        min={min}
        max={max}
        required={required}
        defaultValue={value || ""}
      />
    </label>
  );
  const optional = (label: MessageKey) => `${t(label)} ${t("optional")}`;

  return (
    <dialog ref={ref} className="report-dialog" aria-label={t("ownVehicle")} onClose={onClose}>
      <h2>{t("ownVehicle")}</h2>
      <p className="dialog-note">{t("vehicleOnDevice")}</p>
      <form onSubmit={save}>
        <label className="select-row">
          {t("vehicleName")}
          <input name="name" required maxLength={40} pattern=".*\S.*" defaultValue={vehicle.name} />
        </label>
        <label className="select-row">
          {t("vehicle")}
          <select value={kind} onChange={(e) => setKind(e.target.value as Vehicle)}>
            {kinds.map((k) => (
              <option key={k.id} value={k.id}>
                {t(k.label)}
              </option>
            ))}
          </select>
        </label>
        {kind === "car" ? (
          <label className="select-row">
            {t("carEngine")}
            <select value={fuel} onChange={(e) => setFuel(e.target.value as OwnVehicle["fuel"])}>
              {FUELS.map((f) => (
                <option key={f.id} value={f.id}>
                  {t(f.label)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {electric ? (
          <>
            {field("range", t("evRange", { unit: symbol }), range, {
              min: Math.round(50 / kmPerUnit),
              max: Math.round(1000 / kmPerUnit),
            })}
            {field(
              "battery",
              optional("evBattery"),
              vehicle.batteryKwh,
              { min: 5, max: 300 },
              false,
            )}
            {field("maxKw", optional("evMaxKw"), vehicle.maxKw, { min: 2, max: 1000 }, false)}
            <fieldset className="own-vehicle-plugs">
              <legend>{t("evPlugs")}</legend>
              {PLUGS.map(({ id, label }) => (
                <label key={id} className="check-row">
                  <input
                    type="checkbox"
                    checked={plugs.includes(id)}
                    onChange={(e) =>
                      setPlugs(e.target.checked ? [...plugs, id] : plugs.filter((p) => p !== id))
                    }
                  />
                  {t(label)}
                </label>
              ))}
            </fieldset>
          </>
        ) : null}
        {kind === "truck" ? (
          <>
            {field("height", t("truckHeight"), vehicle.heightM, TRUCK_HEIGHT)}
            {field("weight", t("truckWeight"), vehicle.weightT, TRUCK_WEIGHT)}
          </>
        ) : null}
        <div className="report-actions">
          {onDelete ? (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                onDelete();
                onClose();
              }}
            >
              {t("deleteVehicle")}
            </button>
          ) : null}
          <button type="button" className="link-button" onClick={() => ref.current?.close()}>
            {t("cancel")}
          </button>
          <button type="submit" className="action primary" disabled={electric && !plugs.length}>
            {t("save")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
