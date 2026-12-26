# the switch as the README has it: its last block with "nohup" there or back; waits instead of tail -f
import re, sys
t = open("scripts/data/transit-motis/README.md").read()
blocks = [re.sub(r"^   ", "", b, flags=re.M) for b in re.findall(r"```bash\n(.*?)```", t, flags=re.S) if "nohup" in b]
b = blocks[0 if sys.argv[1] == "there" else 1]
print(re.sub(r"^tail -f.*$", "", b, flags=re.M).strip() + "\nwait $!")
