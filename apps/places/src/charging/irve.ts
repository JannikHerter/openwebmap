import { type PointState, timeOf } from "./live-states.ts";
import { notPublic } from "./not-public.ts";
import { CsvRows, evseKey, looksLikeId, looksLikePerson, type PieceParser } from "./parse.ts";
import { clean, type OnStation, type Plug } from "./site-collector.ts";

/**
 * France's charge points ("Base nationale consolidée IRVE", transport.data.gouv.fr, Licence Ouverte
 * 2.0): two CSV files for all operators, one line per charge point, joined by `id_pdc_itinerance`.
 * Pure parsers, fixtures in test/fixtures/irve-*. Feed texts are untrusted (kept as plain strings).
 */

/** Calls `onRow` with a function that reads a line's field by its column's name. */
class CsvTable implements PieceParser {
  private readonly decoder = new TextDecoder();
  private readonly rows: CsvRows;

  constructor(needed: string[], onRow: (field: (name: string) => string) => void) {
    let columns: Map<string, number> | undefined;
    let row: string[] = [];
    const field = (name: string) => row[columns?.get(name) ?? -1] ?? "";
    this.rows = new CsvRows((cells) => {
      if (!columns) {
        columns = new Map(cells.map((name, i) => [name.trim(), i]));
        const missing = needed.filter((name) => !columns?.has(name));
        if (missing.length) throw new Error(`irve: no column ${missing.join(", ")}`);
        return;
      }
      row = cells;
      onRow(field);
    }, ",");
  }

  push(chunk: Uint8Array): void {
    this.rows.push(this.decoder.decode(chunk, { stream: true }));
  }

  end(): void {
    this.rows.push(this.decoder.decode());
    this.rows.end();
  }
}

/** Who runs a charge point: country and operator code of its id ("FRS28E127475" → "FRS28"). */
const ownerOf = (id: string) => id.slice(0, 5);

/** AC goes to 43 kW (three phases, 63 A); operators write 43.47 and 44.16 for it too. */
const MAX_AC_KW = 45;

/**
 * The plugs of a line. The file has one power for the charge point: next to a DC plug it is
 * that one's, and a Type 2 socket's isn't known. Two operators write watts.
 */
function plugsOf(field: (name: string) => string): Plug[] {
  const has = (name: string) => field(`prise_type_${name}`).toLowerCase() === "true";
  let kw = Number(field("puissance_nominale")) || 0;
  if (kw > 1000) kw /= 1000;
  // whole kW from 10 on: 22.08, 22.2 and 22 would be rows of their own on the card
  kw = kw >= 10 ? Math.round(kw) : Math.round(kw * 10) / 10;
  const plugs: Plug[] = [];
  // there is no fast charger with 1.2 kW: the power is another number then
  const dcKw = kw < 3 ? 0 : kw;
  if (has("combo_ccs")) plugs.push({ plug: "ccs", powerKw: dcKw, dc: true });
  if (has("chademo")) plugs.push({ plug: "chademo", powerKw: dcKw, dc: true });
  // (157 sites have 150, 300 or 720 kW and only a Type 2 socket)
  const unknown = kw > MAX_AC_KW || (plugs.length > 0 && !dcKw);
  if (has("2")) plugs.push({ plug: "type2", powerKw: unknown ? 0 : kw, dc: false });
  if (!plugs.length) plugs.push({ plug: "other", powerKw: kw, dc: false });
  return plugs;
}

/**
 * The static file (133 MB: parsed as it arrives). Left out: chargers a site keeps for its own customers
 * or staff ("Accès réservé" in a customers' car park; elsewhere that flag says nothing, Electra, IONITY
 * and Indigo set it for all of theirs), ones whose name says so and ones only for two-wheelers (the flag counts up to 7.4 kW
 * AC: ENGIE sets it for its 150 kW chargers too).
 */
export class IrveStationParser extends CsvTable {
  constructor(onStation: OnStation) {
    super(
      ["id_pdc_itinerance", "consolidated_longitude", "consolidated_latitude", "prise_type_2"],
      (field) => {
        const id = evseKey(field("id_pdc_itinerance"));
        if (!id) return;
        if (
          field("condition_acces") === "Accès réservé" &&
          field("implantation_station") === "Parking privé réservé à la clientèle"
        )
          return;
        if (notPublic(field("nom_station"))) return;
        const plugs = plugsOf(field);
        if (
          field("station_deux_roues").toLowerCase() === "true" &&
          plugs.every((p) => !p.dc && p.powerKw <= 7.4)
        )
          return;
        const station: Parameters<OnStation>[0] = {
          owner: ownerOf(id),
          lngLat: [
            Number(field("consolidated_longitude") || Number.NaN),
            Number(field("consolidated_latitude") || Number.NaN),
          ],
          points: [{ id, plugs }],
        };
        const { operator, name } = namesOf(
          clean(field("nom_operateur")),
          clean(field("nom_enseigne")),
          clean(field("nom_station")),
        );
        if (operator) station.operator = operator;
        if (name) station.name = name;
        const address = clean(field("adresse_station"));
        if (address) station.address = address;
        onStation(station);
      },
    );
  }
}

/**
 * The network drivers know: the brand (`enseigne`: "eborn", run by "EASYCHARGE"), unless that is
 * the station's name ("Electra Mions - Grand Frais") or part of it. Codes for stations
 * ("LFR4347EVCP03", "Freshmile France/LLPWKKCSG2NS92") and people's names are left out. Pure, unit-tested.
 */
export function namesOf(
  company: string | undefined,
  brand: string | undefined,
  station: string | undefined,
): { operator?: string; name?: string } {
  const perStation = !brand || !!station?.toLowerCase().includes(brand.toLowerCase());
  // "Freshmile | FR*FR1", "E-Totem FR*ETI"
  const operator = (perStation ? (company ?? brand) : brand)?.replace(/[ |]+[A-Z]{2}\*\w{3}$/, "");
  const out: { operator?: string; name?: string } = {};
  if (operator) out.operator = operator;
  const code = station && (looksLikeId(station) || /\/(?=[\w-]*\d)[\w-]{8,}$/.test(station));
  if (station && !code && !looksLikePerson(station)) out.name = station;
  return out;
}

/**
 * The state of a line: "libre" is only free when the charge point is in service. The one
 * without a state ("inconnu") keeps its line, and with it the operator's sign of life.
 */
function statusOf(service: string, occupied: string): string | undefined {
  if (service === "hors_service") return "OUTOFORDER";
  if (service !== "en_service") return undefined;
  if (occupied === "libre") return "AVAILABLE";
  if (occupied === "occupe") return "CHARGING";
  return occupied === "reserve" ? "RESERVED" : undefined;
}

/** The dynamic file (10 MB). A charge point can have several lines, from two publishers. */
export class IrveStateParser extends CsvTable {
  constructor(onState: (state: PointState) => void) {
    super(["id_pdc_itinerance", "etat_pdc", "occupation_pdc", "horodatage"], (field) => {
      const id = evseKey(field("id_pdc_itinerance"));
      if (!id) return;
      onState({
        id,
        status: statusOf(field("etat_pdc"), field("occupation_pdc")),
        at: timeOf(field("horodatage"), "Europe/Paris"),
        owner: ownerOf(id),
      });
    });
  }
}
