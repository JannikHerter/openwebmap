"""python3 trial/test_txc.py: hand-made files in the structure of the public UK PTI Profile 1.1.A and its note on versions 2.0. No publisher's data."""
import datetime as dt, io, os, sys, unittest, zipfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import txc
D = dt.date.fromisoformat; LO, HI = D("2026-12-29"), D("2027-02-26")
MF, SAT, SUN = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday"), ("Saturday",), ("Sunday",)
def days(*names): return f"<OperatingProfile><RegularDayType><DaysOfWeek>{''.join(f'<{n}/>' for n in names)}</DaysOfWeek></RegularDayType></OperatingProfile>"
def file(revision=0, start="2026-01-04", end=None, journeys=(("VJ1", "07:30:00", MF),), code="PF0000459:134", lines=("PR1",), noc="ABCD", usual="", extra="", direction="outbound"):
    """journeys: (code, departure, days or None[, line])"""
    js = "".join(f"<VehicleJourney><OperatorRef>O1</OperatorRef>{days(*d) if d else ''}<VehicleJourneyCode>{c}</VehicleJourneyCode><ServiceRef>{code}</ServiceRef>"
                 f"<LineRef>{noc}:{code}:{l[0] if l else lines[0]}</LineRef><JourneyPatternRef>JP1</JourneyPatternRef><DepartureTime>{t}</DepartureTime></VehicleJourney>" for c, t, d, *l in journeys)
    return f'''<?xml version="1.0" encoding="utf-8"?><TransXChange xmlns="http://www.transxchange.org.uk/" RevisionNumber="{revision}" SchemaVersion="2.4">
<Operators><Operator id="O1"><NationalOperatorCode>{noc}</NationalOperatorCode><OperatorShortName>Example</OperatorShortName></Operator></Operators>
<Services><Service RevisionNumber="{revision}"><ServiceCode>{code}</ServiceCode><Lines>{"".join(f'<Line id="{noc}:{code}:{l}"><LineName>{l}</LineName></Line>' for l in lines)}</Lines>
<OperatingPeriod><StartDate>{start}</StartDate>{f"<EndDate>{end}</EndDate>" if end else ""}</OperatingPeriod>{usual}<RegisteredOperatorRef>O1</RegisteredOperatorRef>
<StandardService><Origin>A</Origin><Destination>B</Destination><JourneyPattern id="JP1"><Direction>{direction}</Direction></JourneyPattern></StandardService></Service></Services>
<VehicleJourneys>{js}{extra}</VehicleJourneys></TransXChange>'''.encode()
def read(*a, **k): return txc.read(io.BytesIO(file(*a, **k)))[0]
def gone(versions, line="PR1"):
    g, doubt = txc.superseded(versions, line, LO, HI)
    return {i: [LO + dt.timedelta(x) for x in range((HI - LO).days + 1) if b >> x & 1] for i, b in g.items()}, doubt
class Reading(unittest.TestCase):
    def test_version(self):
        v = read(3, "2027-01-10", journeys=(("VJ1", "07:30:00", MF), ("VJ2", "00:10:00", SAT)))
        self.assertEqual((v.noc, v.service, v.revision, v.start, v.end, v.lines), ("ABCD", "PF0000459:134", 3, D("2027-01-10"), txc.FOREVER, {"PR1"}))
        self.assertEqual(v.journeys, [("VJ1", "PR1", 450, 31, False), ("VJ2", "PR1", 10, 32, False)])
    def test_end(self): self.assertEqual(read(end="2027-01-02").end, D("2027-01-02"))
    def test_the_services_days_unless_the_journey_has_its_own(self):
        self.assertEqual([j.weekdays for j in read(usual=days(*MF), journeys=(("1", "07:00:00", None), ("2", "07:00:00", SAT))).journeys], [31, 32])
    def test_days_not_said(self): self.assertIsNone(read(journeys=(("1", "07:00:00", None),)).journeys[0].weekdays)
    def test_groups_of_older_files(self):
        for g, bits in (("MondayToFriday", 31), ("NotSunday", 63), ("Weekend", 96), ("MondayToSunday", 127)): self.assertEqual(read(journeys=(("1", "07:00:00", (g,)),)).journeys[0].weekdays, bits)
    def test_holidays_only(self):
        self.assertEqual(read(usual="<OperatingProfile><RegularDayType><HolidaysOnly/></RegularDayType></OperatingProfile>", journeys=(("1", "07:00:00", None),)).journeys[0].weekdays, 0)
    def test_a_journey_like_another(self):
        like = "<VehicleJourney><VehicleJourneyCode>VJ9</VehicleJourneyCode><ServiceRef>PF0000459:134</ServiceRef><LineRef>ABCD:PF0000459:134:PR1</LineRef><VehicleJourneyRef>VJ1</VehicleJourneyRef><DepartureTime>09:00:00</DepartureTime></VehicleJourney>"
        self.assertEqual(read(extra=like).journeys[1], ("VJ9", "PR1", 540, 31, False))
        self.assertEqual(len(read(extra=like.replace(">VJ1<", ">VJ9<")).journeys), 2)  # (refers to itself)
    def test_zips_in_a_zip(self):
        inner, outer = io.BytesIO(), io.BytesIO()
        with zipfile.ZipFile(inner, "w") as z: z.writestr("b.xml", file(1)); z.writestr("readme.txt", "x")
        with zipfile.ZipFile(outer, "w") as z: z.writestr("a.xml", file(0)); z.writestr("n.zip", inner.getvalue())
        outer.seek(0); self.assertEqual([(n, txc.read(f)[0].revision) for n, f in txc.files(outer)], [("a.xml", 0), ("n.zip/b.xml", 1)])
class Versions(unittest.TestCase):
    def test_a_later_start_ends_the_older_one_from_then_on(self):
        g, doubt = gone([read(0), read(1, "2027-01-10")]); self.assertEqual((min(g[0]), max(g[0]), list(g), doubt), (D("2027-01-10"), HI, [0], {}))
    def test_both_began_long_ago(self):
        """What the GTFS can't say: it cuts both starts to its own first day."""
        self.assertEqual(len(gone([read(4, "2026-11-01"), read(3, "2026-09-01")])[0][1]), 60)
    def test_the_notes_example_a_short_period_and_then_the_usual_one_again(self):
        g, _ = gone([read(0, "2026-06-06"), read(0, "2027-01-04", "2027-01-08")]); self.assertEqual((min(g[0]), max(g[0]), len(g[0])), (D("2027-01-04"), D("2027-01-08"), 5))
    def test_a_short_period_within_a_short_period(self):
        """The note's 25 August."""
        g, _ = gone([read(0, "2026-06-06"), read(0, "2027-01-04", "2027-01-22"), read(0, "2027-01-11", "2027-01-11")]); self.assertEqual((len(g[0]), g[1], 2 in g), (19, [D("2027-01-11")], False))
    def test_parts_of_one_version_stay(self): self.assertEqual(gone([read(2), read(2, journeys=(("VJ8", "09:00:00", SAT),))]), ({}, {}))
    def test_a_version_that_has_ended_replaces_nothing(self): self.assertEqual(gone([read(0), read(1, "2026-12-01", "2026-12-27")])[0], {})
    def test_another_service_of_the_same_line_stays(self):
        lost, _ = txc.lost_days([read(0), read(1, "2027-01-10", code="PF0000459:200")], LO, HI); self.assertEqual({g for v in lost.values() for *_, g in v}, {0})
    def test_a_line_the_newer_file_does_not_have_stays(self):
        self.assertEqual(gone([read(0, lines=("PR1", "PR2"), journeys=(("1", "07:00:00", MF, "PR2"),)), read(1, "2027-01-10")], "PR2")[0], {})
    def test_in_doubt_a_weekday_the_newer_one_lacks_stays(self):
        g, doubt = gone([read(0, journeys=(("1", "07:00:00", MF), ("2", "08:00:00", SAT))), read(1, "2027-01-10")])
        self.assertEqual((D("2027-01-16") in g[0], D("2027-01-15") in g[0], doubt["the newer one lacks this weekday or direction"]), (False, True, 6))
    def test_in_doubt_a_direction_the_newer_one_lacks_stays(self): self.assertEqual(gone([read(0, direction="inbound"), read(1, "2027-01-11", "2027-01-15")]), ({}, {"the newer one lacks this weekday or direction": 5}))
    def test_in_doubt_when_revision_and_start_disagree(self): self.assertEqual(gone([read(4, "2027-02-22"), read(5)]), ({}, {"a higher revision that starts earlier": 5}))
class Matching(unittest.TestCase):
    def lost(self, *v): return txc.lost_days(v, LO, HI)[0]
    def ask(self, lost, code="VJ1", departure=450, week=31, end=D("2027-09-29"), clipped=True): return txc.trip_days(lost, "ABCD", "PR1", code, departure, week, end, clipped)
    def test_found(self): self.assertEqual(self.ask(self.lost(read(0), read(1, "2027-01-10", journeys=(("VJ7", "07:30:00", MF),)))).bit_count(), 48)
    def test_not_found(self): l = self.lost(read()); self.assertEqual((self.ask(l, "VJ2"), self.ask(l, week=32), self.ask(l, departure=451)), (None,) * 3)
    def test_after_midnight(self): self.assertEqual(self.ask(self.lost(read(journeys=(("VJ1", "00:10:00", MF),))), departure=1450), 0)
    def test_two_versions_with_the_same_code_and_time_lose_nothing(self): self.assertEqual(self.ask(self.lost(read(0), read(1, "2027-01-10"))), 0)
    def test_the_end_tells_them_apart(self):
        l = self.lost(read(0), read(1, "2027-01-04", "2027-01-08")); self.assertEqual((self.ask(l).bit_count(), self.ask(l, end=D("2027-01-08"), clipped=False)), (5, 0))
if __name__ == "__main__": unittest.main()
