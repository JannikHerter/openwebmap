# Street weather, research scripts

Can we say which street is icy, wet, sunny or shady in the next 48 hours? These scripts answered the first questions.
Run them in one work folder (`venv` with numpy, eccodes, rasterio, pyproj, osmium), data next to them.

| Script | Question |
|---|---|
| `recorder.py`, `start-recorder.sh` | Records road weather stations and the forecasts of the time (also `.github/workflows/street-weather-record.yml`) |
| `get-fmi.sh`, `sky_gain.py`, `meps.py`, `sky_score.py` | Does the lidar sky improve the road's temperature? FMI's three winters (CC BY 4.0, b2share `nha1n-paf80`) |
| `get-nrw.sh`, `shade_photo.py`, `shade_caster.py` | Do computed shadows lie where aerial photos show them, and what casts the wrong ones? |
| `osm_cut.py`, `horizon.c`, `sky.py`, `sky_photo.py` | The sky per 10 m of street, and how small it can be stored (`gcc -O3 -march=native -ffast-math -shared -fPIC horizon.c -o horizon.so -lm`) |
| `get-iowa.py`, `build-roadsurf.sh`, `road.py`, `ice_run.py`, `ice_score.py` | Does a road model beat "air below 0 °C and wet"? |
| `classes.py` | How many kinds of sky does routing need? |
| `demo.py`, `demo.tpl.html` | A map of central Münster with a time slider |
