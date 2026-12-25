"""Takes the live delays out of a MOTIS config: the boards here are the timetable's."""
import re
import sys

for f in sys.argv[1:]:
    t = open(f).read()
    open(f, "w").write(re.sub(r"^      rt:\n(?:        .*\n?)+", "", t, flags=re.M))
