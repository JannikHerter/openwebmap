# Is the timetable's file in the release, whole or with all its parts? whole.py <name> <file with "name size" lines>
import sys

name, listed = sys.argv[1], dict(line.split() for line in open(sys.argv[2]))
if name not in listed:
    parts = [listed[f"{name}.{i}"] for i in range(10) if f"{name}.{i}" in listed]
    if not parts or f"{name}.{len(parts) - 1}" not in listed or any(int(size) != 1900 << 20 for size in parts[:-1]):
        sys.exit(f"::error::{name} isn't there, or not all of its parts: {[n for n in listed if n.startswith(name)]}")
