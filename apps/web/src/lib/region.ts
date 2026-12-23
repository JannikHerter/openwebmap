import { decodePolyline } from "@openwebmap/shared/polyline";
import type { REGION_CODES } from "@openwebmap/shared/region";
import { REGION_BOUNDS } from "../config.ts";
import type { LngLat } from "./geo.ts";
import { ADDITIONAL_AREAS } from "./region-areas.ts";

export type Country = (typeof REGION_CODES)[number];
export const expandedRegion = ADDITIONAL_AREAS.length > 0;

/*
 * Rough outlines (about 1–3 km off along the borders; border towns can come out wrong). Good
 * enough for holidays and coverage notes; anything else in the region counts as Germany.
 */

const BELGIUM: LngLat[] = [
  [2.54, 51.09],
  [3.37, 51.37],
  [3.83, 51.21],
  [4.24, 51.35],
  [4.38, 51.45],
  [4.84, 51.48],
  [5.1, 51.43],
  [5.24, 51.26],
  [5.5, 51.3],
  [5.84, 51.16],
  [5.64, 50.85],
  [5.7, 50.76],
  [6.02, 50.75],
  [6.27, 50.62],
  [6.4, 50.33],
  [6.13, 50.13],
  [5.75, 49.99],
  [5.9, 49.65],
  [5.82, 49.55],
  [5.47, 49.5],
  [4.86, 49.79],
  [4.8, 50.15],
  [4.23, 49.96],
  [4.14, 50.27],
  [3.71, 50.3],
  [3.29, 50.53],
  [3.02, 50.77],
  [2.63, 50.82],
];

const NETHERLANDS: LngLat[] = [
  [3.36, 51.37],
  [3.6, 51.6],
  [4.0, 52.0],
  [4.5, 52.5],
  [4.7, 53.0],
  [4.9, 53.3],
  [5.5, 53.5],
  [6.3, 53.55],
  [7.2, 53.35],
  [7.22, 53.2],
  [7.05, 52.65],
  [6.7, 52.5],
  [7.05, 52.35],
  [6.75, 52.03],
  [6.0, 51.85],
  [5.95, 51.73],
  [6.2, 51.4],
  [6.05, 51.1],
  [6.02, 50.75],
  [5.7, 50.76],
  [5.64, 50.85],
  [5.84, 51.16],
  [5.5, 51.3],
  [5.24, 51.26],
  [5.1, 51.43],
  [4.84, 51.48],
  [4.38, 51.45],
  [4.24, 51.35],
  [3.83, 51.21],
];

/* From the OSM boundaries (relations 16239, 51701, 1155955), simplified to ~0.7 km (0.007°;
 * Liechtenstein ~0.5 km), so that border towns such as Konstanz, Kreuzlingen, St. Margrethen
 * and Chiasso land on their side (region.test.ts). Precision 3 preserves all the
 * original vertices, listed as coordinates in the Android port (Region.kt). */
const AUSTRIA = decodePolyline(
  "g{{AklSfBl@d@WNq@xAOd@lAj@NTOFrAlC`CbAbE@rBQBa@O]gA]^oBgASjBl@^M|Ah@d@yAZS`@e@iA{@ZDj@_Ap@JvA_@ZIQc@|@q@KDVNIHrAc@pAd@Je@tB_AU_@t@LbAlB|@TlBe@pFzAE`AaAO[ZYHiAb@\\x@O\\k@d@VHjA\\d@bA`@zApBx@gAb@\\d@aAdAf@L_A\\WEYl@Y`@ZRYb@?Fj@b@HRs@UaBd@gAHeCp@eBOqATJf@i@t@h@v@I`A{Gp@cAX@DgAf@c@S_C]q@?mA{@LeA]JuCk@NMg@gAe@UsAp@kA`@Dh@aCjBn@x@IHcDXJkAqFV{@TDx@kCp@jARGOoBh@w@Mu@d@sAWoAReEoAa@a@wA}@ViA}@k@Je@e@Do@Wq@s@?G}@NW{@aF@mAr@}AScAgAmAJcAh@s@y@oDh@kAA{Ah@a@De@m@eAAkBoAaD?{@a@_ADsA[m@BaAc@a@Fq@e@eCl@mBRn@~@VBrBb@r@p@a@f@Jp@iAl@p@N{A~@q@a@u@L_AnAk@DUr@n@VQf@NNqCtBu@lA_EAgAp@yAQsBRm@IaBl@oAYyA^mBh@EHe@DqMXeDhAmCQy@RgBe@o@Dq@WCLkATBDe@OyCd@_@IqAXSEgBf@qBHcEV_@[iACaDnA{DWyA^mCr@Y`@w@Sw@V{AW{AXuA_@oEn@YPgAYuAlBsASc@w@MOJe@YM_Co@m@F_@gA_@RY]YJwAScA{@YMPyB}AI}@Re@e@EJOc@q@~@m@oAiAUq@LqA]q@Rk@S_@h@uD[aCEaF`@uAn@I@oAo@_B}@Ji@eBReAWo@[FLkFm@oCVoCjB{F{@Is@XIr@eAd@qBYo@LKeCs@cAUqAy@{@C_@eAi@Jk@Uo@[ECu@eB[^YBmA[OVm@MoAVe@Ug@Ru@OaA{@~AP^MPs@cDc@~Ai@R]kAY@Gy@k@VL|BSH_@]e@PBr@SR_@?@c@o@Ke@T?eAu@k@kBn@e@|@Gc@m@@ESo@^CoAf@Wk@g@HuBYIiAaDc@Os@b@SkA{@q@s@bBYSa@PQMAXa@ND|Cs@tBL`@s@tCQi@k@G\\w@o@q@MqAUU[^]WOyB@q@`@k@LaCjBw@C}Ck@Ua@w@bAOg@sLg@l@mADu@^[m@g@t@SIg@rASOKeCiBw@Mj@u@s@Sj@gAcCo@dBTf@Ul@]i@Qf@Se@_@\\e@i@i@z@m@JD|@}@bBaBZ]^w@UObA_@\\m@X][WhAUAEz@y@RCa@u@AQY{@Zu@oAi@KBi@a@DSy@i@Uw@b@{AGKh@]Q_AHKXa@Qq@`@Il@TRIdATbA_AtCRrAYPq@G]ZCjC}@hB^j@UtBtAp@jApB?b@c@`@\\X_@vM_AfEs@vAc@OI^PLg@\\Ft@O?FWQLJXc@NNXOh@MQSRBzBl@r@G~BsAzCBbAc@`Ck@T_@bA?tA{@rBFxBa@t@^Cp@d@KjAb@~Bg@Se@d@WIMtD[?MvAT|@JUVDh@j@dAUNNn@[x@P?T`AWH`@|A\\b@u@Zn@WfCSL@nCb@CZTXO|A`DhA\\VSh@N\\Md@d@@lAk@PAv@m@^p@~AW\\CvA}@`AHr@b@WfAp@GxAh@CEz@l@p@WPa@fBD|@g@|EPZEf@OAHz@WCKt@[K@d@[b@YY?{@i@IEp@_A|@I|AuAxB_@fBd@j@j@B`@n@Ze@?m@Pl@pCWj@p@l@?f@|@S^dAJZ`@e@dC]Rg@hBN|@{@xBb@H`@x@AhAxAg@lB|@r@WnBv@dB`Dz@rCAtChA|H`BbCNjDbAj@f@`Bl@VEv@b@RbAStBuDfBo@PuA^KG]zDcCvCrCP]pAnAXg@DaB_@wAfA}Bf@D~@i@bAfAZOFt@h@Yx@r@V_@x@Ax@vAk@r@TRm@tBo@r@S|@]F@z@Wn@k@\\k@[U}@oA`CQe@YETn@a@p@JxFrA~@GlAThAaBrBi@@TvCYr@b@dD]ZmAo@SNfAhBJrAvBiAbAIJr@YANbBYfCNlA[XV`ATpFh@TS|BLpFUn@ZD?t@r@d@z@AR^RbCCpBULzArBHq@j@WIbDl@~Af@@Pf@DxAaAw@KzAj@|C`@XI|GWDc@]oAjBUMCdCa@C[{Am@v@l@~Em@t@OnB[FUxDhAt@MbD",
  3,
);

const SWITZERLAND = decodePolyline(
  "gbyAgsJYkATqAa@a@PgDk@cB_@Ai@eAo@qC}@]?\\Q?XdAs@j@W]WFSx@_BaAwAcDWuDoAyDBeIt@uG~A\\p@dAbAy@nAaCp@Rl@bAt@`@l@Qd@h@n@I\\mEx@b@h@Sl@f@Ne@i@{AtB_BNs@b@YR^Zy@~@M~BqBg@iBd@sAy@g@@qAcAiAp@wDeAsBG}@UF]w@HwA{@M@y@\\SIuCd@a@Py@XDTY?]a@Yn@gBSk@RsASYSPiAQm@_A@_D_@m@e@?Ym@q@X_AYUqCc@Mc@oA]He@_@wAt@}@nBSEeAgB?yB_Aq@WmAc@AYaBk@EQt@c@c@?c@s@sAW}Cf@g@h@Pt@[PRn@Qx@HfAhAbAw@\\T`@q@Z{BjBsAPy@VRh@e@AgAr@cCq@w@f@c@Nm@Mm@p@{AZE\\t@DMVNRh@`Af@@yAt@iABs@v@@Xi@~Ag@DUhA`AYwAT[Eu@XDFm@Ia@eBi@u@cABVW?S`@MpAaAHQp@o@mAuAb@_@YWmBk@W}@`@a@_BgAoA@k@uBkAIu@aAC{@eAWDe@a@w@DWf@{AGe@~@[@]}@cAGYcDn@Wb@gA}@k@U{@n@D@VZa@`BV~@]XNVeAhAk@p@_A^iDa@sATaAk@_@SPa@KS[^oA{AcG\\c@YaA\\MX}@v@^Rg@v@Fd@wBb@Ib@`@Xs@Wq@FiAaAyAeAl@i@hAw@Te@m@a@@ScAg@IKd@[HL|Bk@jAk@W]T{@@YWa@Rm@kAWDOk@w@AJs@i@aCPk@c@o@p@g@b@`@`@GHqAf@QLsAY[VyAMi@f@eAWc@oCi@s@zAFvA}Af@q@cASE]b@g@sAg@D[`@w@eAaA[eALkBo@e@|Be@Ao@rARjAfAd@Fd@p@MKtCdA\\z@M?lA\\p@R~Bg@b@EfAYAq@bAaAzGw@Hu@i@g@h@UINnAq@dBIdCe@fAT`BUz@ZvAa@d@X~BYF_A}AgD`AsDyA{AqBeAc@_AgCi@j@y@Nc@]IhA[XNZaA`A{ADQ|BiChEmArGH`D[p@e@|FlAbGaAtAa@AFi@S?QjBIMMh@YCf@hAT@ZqA`@j@a@vBm@O[p@c@{@[ZFjAy@NIn@O?PTb@M\\h@SX{@?CvAOL\\JT]TxD|@`Ab@Gn@bBZ_@R\\f@mAEi@d@OWCFoB[HD]OBIi@Na@Sy@l@k@TXAXIUOHPXx@Qb@j@Gh@WYW`@SrA^N^dBb@SDw@P|@@jGc@~@g@JKdARz@_@h@t@pATlBp@h@Kj@ZzAOxBZ^M~@g@@_@d@AhC|@t@p@lEGn@q@dAIgBi@Z[k@Pd@Ix@f@t@Yz@ZFCd@jAdCVE?y@ZPMn@\\W\\NTz@a@lA`@VPeAfAhBMpCj@dDe@ZG|BeB}@FlA[bA^hB_@hBPlApAe@h@zBt@B@p@`@A\\z@f@Hg@qGVcAX?FWRHP|AVK`@f@PlBvA]nCdFJa@PNzAxEd@APlANELZ^u@n@vBdApAr@`FOPxA|BlA_AlAHlAx@l@u@\\Jr@pBn@l@`ArDdFvI|@}A~CfDh@Yv@j@LcAtAoCt@~@xAb@Pb@bAk@Xl@OjA\\`@OVn@tBb@T\\}@",
  3,
);

const LIECHTENSTEIN = decodePolyline(
  "m|zA_oQTGGKLGMIQaB`@e@Y_Bc@IGk@c@?SXa@[IRYAEh@k@r@@ZeAg@e@`Ac@]y@fArDxA`Bs@dAMTH",
  3,
);

const LUXEMBOURG: LngLat[] = [
  [5.82, 49.55],
  [5.9, 49.65],
  [5.75, 49.99],
  [6.13, 50.18],
  [6.4, 49.82],
  [6.52, 49.72],
  [6.37, 49.46],
  [6.0, 49.45],
];

/** Ray casting: whether a point is inside a ring (first vertex not repeated). */
export function insideRing([x, y]: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as LngLat;
    const [xj, yj] = ring[j] as LngLat;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The map box also contains some places across the border without a routable road. */
export function inCountries([lon, lat]: LngLat): boolean {
  const [[w, s], [e, n]] = REGION_BOUNDS;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

export type CountryArea<T extends string> = [
  code: T,
  bounds: [number, number, number, number],
  rings: [precision: number, line: string][],
];

/** One polygon per island or mainland. Decode a polygon once, when a lookup first
 * hits its box. Inner rings are holes (e.g. another country inside the outline). */
export function countryLookup<T extends string>(areas: CountryArea<T>[]) {
  const polygons = areas.map(([code, [w, s, e, n], lines]) => {
    let rings: LngLat[][] | undefined;
    return (p: LngLat) => {
      if (p[0] < w || p[0] > e || p[1] < s || p[1] > n) return;
      rings ??= lines.map(([precision, line]) => decodePolyline(line, precision));
      if (rings[0] && insideRing(p, rings[0]) && !rings.some((r, i) => i > 0 && insideRing(p, r)))
        return code;
    };
  });
  return (p: LngLat) => {
    for (const find of polygons) {
      const code = find(p);
      if (code) return code;
    }
  };
}
const additionalCountry = countryLookup(ADDITIONAL_AREAS);

/** The country of a point in our region. */
export function countryAt(p: LngLat): Country {
  const extra = additionalCountry(p);
  if (extra) return extra;
  if (insideRing(p, NETHERLANDS)) return "nl";
  if (insideRing(p, BELGIUM)) return "be";
  if (insideRing(p, LUXEMBOURG)) return "lu";
  // Liechtenstein first: the rough outlines of its neighbours overlap it
  if (insideRing(p, LIECHTENSTEIN)) return "li";
  if (insideRing(p, SWITZERLAND)) return "ch";
  if (insideRing(p, AUSTRIA)) return "at";
  return "de";
}

/**
 * German states by their names in the languages the search answers in (results come in the UI
 * language) → ISO 3166-2 code. Regional holidays (Corpus Christi, Reformation Day …) depend
 * on the state.
 */
const DE_STATES: Record<string, string> = {};
// German, then those that differ: English, Dutch, French, Spanish, Italian, Polish, Portuguese,
// Czech, Danish, Swedish
for (const [code, names] of [
  [
    "BW",
    "Baden-Württemberg|Bade-Wurtemberg|Baden-Wurtemberg|Badenia-Wirtembergia|Bade-Vurtemberga|Bádensko-Württembersko",
  ],
  ["BY", "Bayern|Bavaria|Beieren|Bavière|Baviera|Bawaria|Bavorsko"],
  ["BE", "Berlin|Berlijn|Berlín|Berlino|Berlim"],
  ["BB", "Brandenburg|Brandebourg|Brandeburgo|Brandenburgia|Brandemburgo|Braniborsko"],
  ["HB", "Bremen|Brême|Brema|Brémy"],
  ["HH", "Hamburg|Hambourg|Hamburgo|Amburgo|Hamburk"],
  ["HE", "Hessen|Hesse|Assia|Hesja|Hesensko"],
  [
    "MV",
    "Mecklenburg-Vorpommern|Mecklenburg-Western Pomerania|Mecklenburg-Voor-Pommeren|Mecklembourg-Poméranie-Occidentale|Mecklemburgo-Pomerania Occidental|Meclemburgo-Pomerania Anteriore|Meklemburgia-Pomorze Przednie|Meclemburgo-Pomerânia Ocidental|Meklenbursko-Přední Pomořansko",
  ],
  [
    "NI",
    "Niedersachsen|Lower Saxony|Nedersaksen|Basse-Saxe|Baja Sajonia|Bassa Sassonia|Dolna Saksonia|Baixa Saxónia|Dolní Sasko",
  ],
  [
    "NW",
    "Nordrhein-Westfalen|North Rhine-Westphalia|Noordrijn-Westfalen|Rhénanie-du-Nord-Westphalie|Renania del Norte-Westfalia|Renania Settentrionale-Vestfalia|Nadrenia Północna-Westfalia|Renânia do Norte-Vestfália|Severní Porýní-Vestfálsko",
  ],
  [
    "RP",
    "Rheinland-Pfalz|Rhineland-Palatinate|Rijnland-Palts|Rhénanie-Palatinat|Renania-Palatinado|Renania-Palatinato|Nadrenia-Palatynat|Renânia-Palatinado|Porýní-Falc",
  ],
  ["SL", "Saarland|Sarre|Saara|Sársko"],
  ["SN", "Sachsen|Saxony|Saksen|Saxe|Sajonia|Sassonia|Saksonia|Saxónia|Sasko"],
  [
    "ST",
    "Sachsen-Anhalt|Saxony-Anhalt|Saksen-Anhalt|Saxe-Anhalt|Sajonia-Anhalt|Sassonia-Anhalt|Saksonia-Anhalt|Saxónia-Anhalt|Sasko-Anhaltsko",
  ],
  [
    "SH",
    "Schleswig-Holstein|Sleeswijk-Holstein|Szlezwik-Holsztyn|Eslésvico-Holsácia|Šlesvicko-Holštýnsko|Slesvig-Holsten",
  ],
  ["TH", "Thüringen|Thuringia|Thuringe|Turingia|Turyngia|Turíngia|Durynsko"],
] as const)
  for (const name of names.split("|")) DE_STATES[name.toLowerCase()] = code;

/** ISO 3166-2 code of a German state name ("North Rhine-Westphalia" → "DE-NW"). */
export function germanStateCode(name: string | undefined): string | undefined {
  const code = name ? DE_STATES[name.trim().toLowerCase()] : undefined;
  return code ? `DE-${code}` : undefined;
}
