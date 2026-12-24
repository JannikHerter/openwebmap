# Trial: requests as they will probably come: 80 % from the twelve countries, the rest from all. mix.py <twelve> <all> <out>
import json, sys

twelve, europe = (json.load(open(f)) for f in sys.argv[1:3])
mix = {}
for stream, own in twelve.items():
    other = iter(europe[stream])
    mix[stream] = [x for i in range(0, len(own) - 3, 4) for x in (*own[i : i + 4], next(other))]
# a normal Monday that all timetables of this trial have (Prague ends on 5 January, Bratislava starts on the 1st)
out = json.dumps(mix).replace("2027-01-20T", "2027-01-04T")
assert "2027-01-04T" in out
open(sys.argv[3], "w").write(out)
print({k: len(v) for k, v in mix.items()})
