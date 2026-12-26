// The measuring tool also as a careful app would ask: DETAILS0=1 (`details=0`), EVERY=3 (only every third letter and the last one).
import { readFileSync, writeFileSync } from "node:fs";
const f = process.argv[2]; let s = readFileSync(f, "utf8");
const put = (a, b) => { if (s.split(a).length < 2) throw new Error(a); s = s.replace(a, b); };
put("osm_tag=aeroway:aerodrome\"));\n        }\n        out", "osm_tag=aeroway:aerodrome\"));\n        }\n        if std::env::var(\"DETAILS0\").is_ok() { for r in &mut out { r.push_str(\"&details=0\"); } }\n        out");
put("        for n in 1..=text.len() {\n", "        let every: usize = std::env::var(\"EVERY\").map_or(1, |v| v.parse().unwrap());\n        for n in (1..=text.len()).filter(|n| *n == 1 || *n == text.len() || n % every == 0) {\n");
writeFileSync(f, s);
