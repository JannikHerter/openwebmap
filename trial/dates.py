"""dates.py < questions: those before 30 December two weeks later (the holidays one week: New Year), so every question is inside today's timetable."""
import sys
for l in sys.stdin:
    if not l.strip(): continue
    k, a, b, c, d, t, arr = l.split(); t = int(t)
    while t < 1798588800: t += 86400 * (7 if k == "holiday" else 14)
    print(k, a, b, c, d, t, arr)
