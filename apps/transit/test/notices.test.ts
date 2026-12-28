import { describe, expect, it } from "vitest";
import { type Alert, boardNotices, planNotices } from "../src/notices.ts";

const period = (start: string, end: string) => ({ impactPeriod: [{ start, end }] });
const TODAY = period("2026-12-24T19:57:00Z", "2026-12-24T21:57:00Z");
const alert = (headerText?: string, descriptionText?: string, when: object = TODAY): Alert => ({
  ...(headerText !== undefined && { headerText }),
  ...(descriptionText !== undefined && { descriptionText }),
  ...when,
});

/** A row of a board: a tram of Amsterdam's GVB. */
const row = (line: string, departure: string, alerts: Alert[], more: object = {}) => ({
  mode: "TRAM",
  agencyName: "GVB",
  displayName: line,
  place: { scheduledDeparture: departure, departure, alerts },
  ...more,
});
type Row = Parameters<typeof boardNotices>[0][number];
function board(...rows: Row[]) {
  boardNotices(rows);
  return rows.map((r) => (r.notices ?? []).map((n) => `${n.general ? "general: " : ""}${n.title}`));
}
const AT = "2026-12-24T21:14:00Z";
/** The only notice of a single row. */
function shown(...alerts: Alert[]) {
  const only = row("26", AT, alerts);
  boardNotices([only]);
  return (only as Row).notices;
}

describe("a notice's text", () => {
  const title = (...texts: [string?, string?]) => shown(alert(...texts))?.[0]?.title;
  const text = (html: string) => shown(alert("Titel", html))?.[0]?.text;

  it("is the headline, with what the description adds", () => {
    expect(shown(alert("Amsterdam Central St.", "Fewer trains are running."))).toEqual([
      {
        title: "Amsterdam Central St.",
        text: "Fewer trains are running.",
        from: "2026-12-24T19:57:00.000Z",
        until: "2026-12-24T21:57:00.000Z",
      },
    ]);
    expect(title("Plus d'information :", "<p>Un vol de câble.</p>")).toBe(
      "Plus d'information : Un vol de câble.",
    );
    expect(title("", "<p>Un vol de câble.</p>")).toBe("Un vol de câble.");
    expect(title("Hinweis:", "<p> </p>")).toBe("Hinweis:");
    expect(shown(alert("", " "))).toBeUndefined();
  });

  it("is said once: whole, cut off at 100 characters, or with other spaces", () => {
    const whole = "Tram 26 stopt hier niet. Oorzaak: Stroomstoring.";
    const cutOff = "Tram 26 stopt hier niet. Oorz…";
    const notices = shown(alert(cutOff, whole), alert(whole, whole), alert(`${whole} `));
    expect(notices).toMatchObject([{ title: whole }]);
    expect(notices?.[0]?.text).toBeUndefined();
  });

  it("is plain text with its lines, without links and the words that lead to one", () => {
    expect(
      text(
        '<p>Bus &amp; <b>tram</b><br/>s&#39;arrêtent <span class="x">ici</span> .</p>' +
          '<p>Pour mieux comprendre, cliquez sur : <a href="https://intern.example/x">ce lien</a></p>',
      ),
    ).toBe("Bus & tram\ns'arrêtent ici.");
    expect(text("<b>U9:</b><ul><li> kein Betrieb</li><li><br></li></ul>Danke.")).toBe(
      "U9:\n• kein Betrieb\nDanke.",
    );
    // (lines wrapped at 80 characters, as NS sends them)
    expect(text("Neem uw afval\nmee.\n\nBedankt.")).toBe("Neem uw afval mee.\nBedankt.");
    expect(text("Ligne <a>R4</a> interrompue. Info trafic sur www.example.com :")).toBe(
      "Ligne R4 interrompue.",
    );
    expect(text("Voir https://example.com/a?b=1 pour la suite.")).toBe("Voir pour la suite.");
    // (not a tag, and once decoded not one either)
    expect(text("<Sperrung> &lt;b&gt; &amp;lt;")).toBe("<Sperrung> <b> &lt;");
  });

  it("is cut between two words when it is long", () => {
    const long = text("Mot suivant, ".repeat(250)) ?? "";
    expect(long.length).toBeLessThanOrEqual(1502);
    expect(long).toMatch(/(suivant|Mot) …$/);
    expect(text(`Texte.${"<b></b>".repeat(570)} <a href="x">`)).toBe("Texte.");
  });
});

describe("a departure board", () => {
  const here = alert("Tram 26 stopt hier niet.");

  it("shows a notice only on departures in its period", () => {
    expect(
      board(
        row("26", "2026-12-24T19:50:00Z", [here]),
        row("26", "2026-12-24T21:44:00Z", [here]),
        row("26", "2026-12-24T22:00:00Z", [here]),
        // planned within it, a delay takes the tram out of it
        row("26", AT, [here], {
          place: { scheduledDeparture: AT, departure: "2026-12-24T22:10:00Z", alerts: [here] },
        }),
      ),
    ).toEqual([[], [here.headerText], [], [here.headerText]]);
  });

  it("knows open ends: 1970, none at all, and no period", () => {
    const open = (when: object) => shown(alert("Omleiding", undefined, when))?.[0];
    const start = "2026-12-05T16:04:00Z";
    const since = { title: "Omleiding", from: "2026-12-05T16:04:00.000Z" };
    expect(open(period(start, "1970-01-01T00:00:00Z"))).toEqual(since);
    expect(open({ impactPeriod: [{ start }] })).toEqual(since);
    expect(open({})).toEqual({ title: "Omleiding" });
    expect(open({ communicationPeriod: [{ start }] })).toEqual(since);
    expect(open({ communicationPeriod: [{ start: "2027-05-13T23:00:00Z" }] })).toBeUndefined();
  });

  it("tells what is about a line from what is about all of them, the shortest-lived first", () => {
    const holidays = alert("Kerstvakantie", undefined, period("2026-12-17T12:30:00Z", ""));
    const works = alert("Werk aan het spoor", undefined, period("2026-12-01T00:00:00Z", ""));
    expect(
      board(
        row("26", AT, [holidays, works, here]),
        row("2", AT, [holidays]),
        row("12", AT, [holidays]),
        row("52", AT, [], { mode: "SUBWAY" }),
      ),
    ).toEqual([
      [here.headerText, works.headerText, "general: Kerstvakantie"],
      ["general: Kerstvakantie"],
      ["general: Kerstvakantie"],
      [],
    ]);
  });

  it("takes a notice of two lines for theirs, unless the operator has no others of the kind", () => {
    const both = alert("Tram 19 en 26 stoppen hier niet.");
    const metro = { mode: "SUBWAY" };
    const rows = [row("19", AT, [both]), row("26", AT, [both])];
    expect(board(...structuredClone(rows), row("2", AT, []))).toEqual([
      [both.headerText],
      [both.headerText],
      [],
    ]);
    const general = [`general: ${both.headerText}`];
    expect(board(...rows, row("52", AT, [], metro))).toEqual([general, general, []]);
  });

  it("says once what every row has at a stop of one line", () => {
    expect(board(row("26", AT, [here]), row("26", AT, [here]))).toEqual([
      [`general: ${here.headerText}`],
      [`general: ${here.headerText}`],
    ]);
  });

  it("takes the alerts of the trip and of the stop, and sends them no more", () => {
    const tram = row("26", AT, [here], { alerts: [alert("Vertraging")] });
    expect(board(tram)).toEqual([["Vertraging", here.headerText]]);
    expect(JSON.stringify(tram)).not.toContain("alerts");
  });
});

describe("a plan", () => {
  const here = alert("Tram 26 stopt hier niet.");
  const stop = (name: string, alerts: Alert[] = []) => ({ name, alerts });
  const leg = (line: string, from: Alert[], to: Alert[], more: object = {}) => ({
    mode: "TRAM",
    agencyName: "GVB",
    tripId: `trip-${line}`,
    displayName: line,
    from: stop("Centraal", from),
    to: stop("IJburg", to),
    startTime: "2026-12-24T21:50:00Z",
    endTime: "2026-12-24T22:10:00Z",
    scheduledStartTime: "2026-12-24T21:50:00Z",
    scheduledEndTime: "2026-12-24T22:10:00Z",
    ...more,
  });
  type Leg = Parameters<typeof planNotices>[0][number]["legs"][number];
  function planned(...legs: Leg[]) {
    planNotices([{ legs }]);
    return legs.map(({ from, notices, to }) =>
      [from.notices, notices, to.notices].map((all) =>
        (all ?? []).map((n) => `${n.general ? "general: " : ""}${n.title}`),
      ),
    );
  }

  it("says at the stop what is only about that stop, when the ride is there", () => {
    expect(planned(leg("26", [here], []))).toEqual([[[here.headerText], [], []]]);
    // it ends before the tram gets there
    expect(planned(leg("26", [], [here]))).toEqual([[[], [], []]]);
  });

  it("says on the ride what is about both its stops or the ride itself", () => {
    const works = alert("Tram 26 rijdt om.");
    expect(planned(leg("26", [here], [here], { alerts: [works] }))).toEqual([
      [[], [works.headerText, here.headerText], []],
    ]);
  });

  it("marks what three lines have as general, also where a ride has it at one end only", () => {
    const strike = alert("Staking");
    const general = ["general: Staking"];
    expect(
      planned(
        leg("1", [strike], [strike]),
        leg("2", [strike], [strike]),
        leg("3", [strike], [strike]),
        leg("RE 19", [], [alert("Staking", undefined, {})], { agencyName: "VIAS" }),
      ),
    ).toEqual([
      [[], general, []],
      [[], general, []],
      [[], general, []],
      [[], [], general],
    ]);
  });

  it("keeps a closed track at the rides it stops, also if it stops all of them", () => {
    const closed = alert("Köln – Düsseldorf gesperrt");
    const own = [[], [closed.headerText], []];
    expect(
      planned(
        leg("RE 1", [], [], { alerts: [closed] }),
        leg("RE 5", [], [], { alerts: [closed] }),
        leg("52", [], []),
      ),
    ).toEqual([own, own, [[], [], []]]);
    // three trains, not three lines
    const train = (number: string) =>
      leg(`TGV ${number}`, [], [], {
        mode: "HIGHSPEED_RAIL",
        tripShortName: number,
        alerts: [closed],
      });
    expect(planned(train("6603"), train("6607"), train("6611"))).toEqual([own, own, own]);
  });

  it("leaves out the stops on the way, and the walks to and from the stops", () => {
    const walk = { ...leg("", [here], []), mode: "WALK", tripId: undefined };
    const ride = leg("26", [], [], { intermediateStops: [stop("Dam", [here])] });
    expect(planned(ride, walk)).toEqual([
      [[], [], []],
      [[], [], []],
    ]);
    expect(JSON.stringify([ride, walk])).not.toContain("stopt hier niet");
  });

  it("still gives released Android apps headlines, with the stop's name, general ones last", () => {
    const strike = { headerText: "Staking" };
    const own = (line: string) => alert(`Lijn ${line} rijdt om`);
    const legs: Leg[] = [
      leg("26", [here], [], { alerts: [alert("Omleiding\n\nvia Dam")] }),
      leg("7", [], [], {}),
      ...["1", "2", "3"].map((line) => leg(line, [], [], { alerts: [strike, own(line)] })),
    ];
    planNotices([{ legs }]);
    expect(legs[2]?.alerts).toEqual([{ headerText: "Lijn 1 rijdt om" }, strike]);
    expect(legs[0]?.alerts).toEqual([
      { headerText: "Centraal: Tram 26 stopt hier niet." },
      { headerText: "Omleiding via Dam" },
    ]);
    // `notices` is there without any too: the apps know then that `alerts` are only these
    expect(legs[1]).toMatchObject({ notices: [] });
    expect(legs[1]?.alerts).toBeUndefined();
  });
});
