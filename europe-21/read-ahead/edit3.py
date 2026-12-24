s=open("tools/cold.cc").read()
s=s.replace('    out += " nodes "','''    if (getenv("OWM_PAGES")) { static int k = 0; std::ofstream f(std::string(getenv("OWM_PAGES")) + std::to_string(k++)); for (int t = 1; t < 5; ++t) f << at[t] / 4096 << " "; f << "\\n"; for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) f << p << "\\n"; }
    out += " nodes "''',1)
open("tools/cold.cc","w").write(s)
