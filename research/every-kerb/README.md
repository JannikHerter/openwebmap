Research branch, never merged: can a 3 cm kerb be seen in open airborne laser scans? Data: AHN6 (CC0), BGT (CC0),
kerb tags from OpenStreetMap (© OpenStreetMap contributors, ODbL) in sample2.json, Dutch stop register CHB (CC0).

## Result (24 December 2026)

Rule and pass mark were pushed first (f4e16a0dd), then `final.py` ran once on the test half:

```
1530 kerbs, {'test'}; natural mix 1112, over 3 cm there 15.3%
called free: 20.2% of the low ones, 7 of 576 over 3 cm (1.22%)
WRONG PER KERB 1.08% (95 %: 0.44% to 2.18%); PER CROSSING 2.14% (0.87% to 4.31%)
plain count in the natural mix: 3 of 193 = 1.6% (0.3% to 4.5%)
  wrong: 11549927976 raised None 2024-01-25 inrit dist 0.58 [2.2, 1.5, 0.1, -1.4, -2.4, -1.1] [155452.45, 467953.0]
  wrong: 11549927978 raised None 2024-01-25 inrit dist 0.55 [-2.5, -2.1, -0.5, 0.7, 1.0, 0.2, -0.2, -1.0] [155447.63, 467953.01]
  wrong: 7993314850 raised None 2023-03-28 rijbaan lokale weg dist 0.08 [0.6, 0.7, 0.0, -0.4, -1.1, -1.4, -1.2, 1.5] [232434.74, 582656.61]
  wrong: 5830879721 raised None 2023-09-20 fietspad dist 0.32 [0.2, 0.2, 2.1, 2.6, 3.7, 4.8] [120376.42, 487942.48]
  wrong: 13781649306 raised 0.05 2026-04-30 rijbaan lokale weg dist 0.07 [1.0, 0.7, 1.0, -0.1] [203437.07, 532903.46]
  wrong: 9974480558 raised None 2022-08-24 parkeervlak dist 0.12 [-0.1, 1.0, 1.4, 0.6, -0.9, 7.8, 9.4, 8.4] [184393.72, 578515.14]
  wrong: 11549927977 raised None 2024-01-25 inrit dist 0.43 [-1.4, -2.4, -1.1, -0.0, -0.8, -1.2, -2.5, -2.1] [155450.14, 467953.65]
```

Pass mark: 2 % of crossings. Narrowly not passed, so a laser scan alone may not call a kerb passable. The test half is used up: a new rule needs a new sample.
