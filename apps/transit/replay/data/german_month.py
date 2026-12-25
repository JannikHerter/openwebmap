"""One month of piebro/deutsche-bahn-data (parquet) as one small text file per day, in the format of swiss_day.py.

    python german_month.py <data-YYYY-MM.parquet> <folder>

A day's file has the trains that start on it. How known: P last news of the operator, N none. The data gives a train
nobody reported its planned times, so it looks punctual: N hardly ever occurs.
Last field of a stop: a an extra stop, A no arrival (cancelled), D no departure (cancelled).
"""
import subprocess
import sys
from pathlib import Path

import duckdb

file, folder = sys.argv[1], Path(sys.argv[2])
folder.mkdir(parents=True, exist_ok=True)
db = duckdb.connect()
db.execute("SET threads=2; SET memory_limit='2GB'; SET preserve_insertion_order=false")
# A stop's id is the ride's, its start and the stop's number: -5787702072789798988-2609302347-4. The type of a train is often its
# operator ("HLB"): the line tells more ("RB75", "S9").
db.execute(
    """
    CREATE TABLE calls AS
    SELECT regexp_replace(id, '-[0-9]+$', '') AS ride, regexp_extract(id, '-([0-9]{6})[0-9]{4}-[0-9]+$', 1) AS day,
      train_line_station_num AS num, ltrim(eva, '0') AS eva, coalesce(station_name, xml_station_name) AS name,
      CASE WHEN regexp_matches(train_type, '^(ICE|IC|EC|ECE|TGV|RJ|RJX|NJ|EN|FLX|ES|EST|THA|WB|D|IRE|S)$') THEN train_type
        WHEN regexp_matches(line_number, '^S ?[0-9]') THEN 'S'
        WHEN regexp_matches(line_number, '^(RE|MEX|FEX|IRE|RRX)') OR train_type IN ('RE', 'MEX', 'FEX') THEN 'RE' ELSE 'RB' END AS kind, train_number AS number,
      coalesce(line_number, '') AS line, is_additional_stop AS added, is_replacement_train AS replacement,
      arrival_is_canceled AS no_arr, departure_is_canceled AS no_dep,
      arrival_planned_time AS pa, arrival_change_time AS aa, departure_planned_time AS pd, departure_change_time AS ad
    FROM read_parquet(?)
    """,
    [file],
)
for (day,) in db.execute("SELECT DISTINCT day FROM calls WHERE regexp_full_match(day, '[0-9]{6}') ORDER BY day").fetchall():
    rows = db.execute(
        """
        WITH d AS (SELECT strptime(?, '%y%m%d') AS zero)
        SELECT ride, kind, number, line, replacement, eva, name, added, no_arr, no_dep,
          date_diff('minute', zero, pa), date_diff('second', pa, aa), date_diff('minute', zero, pd), date_diff('second', pd, ad)
        FROM calls, d WHERE day = ? ORDER BY ride, num
        """,
        [day, day],
    )
    names, last, calls = {}, None, 0
    path = folder / f"20{day[:2]}-{day[2:4]}-{day[4:]}.tsv.zst"
    with subprocess.Popen(["zstd", "-q", "-f", "-12", "-o", str(path)], stdin=subprocess.PIPE, text=True) as zstd:
        out = zstd.stdin.write
        while batch := rows.fetchmany(50_000):
            for ride, kind, number, line, repl, eva, name, added, no_arr, no_dep, pa, la, pd, ld in batch:
                if ride != last:
                    last = ride
                    out(f"T\t{ride}\t\tZug\t{kind}\t{line or number}\t\t{'x' if repl else ''}\n")
                names.setdefault(eva, name)
                calls += 1
                one = lambda at, late: "-\t-\t-" if at is None else f"{at}\t{0 if late is None else late}\t{'N' if late is None else 'P'}"
                out(f"{eva}\t{one(pa, la)}\t{one(pd, ld)}\t{'a' if added else ''}{'A' if no_arr else ''}{'D' if no_dep else ''}\n")
        for eva, name in names.items():
            out(f"S\t{eva}\t{name}\n")
    print(day, calls, "calls", len(names), "stops", path.stat().st_size, "bytes", flush=True)
