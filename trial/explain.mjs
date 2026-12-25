// what the pack knows of each word: a command of the tool for this trial only
export default {
"engine/crates/owm-search/src/pack/mod.rs":[
[`    /// The areas around the map with about so many places.
`,`    /// What is known of a word (for the trial).
    pub fn look_from(&self, at: Option<(f64, f64)>) {
        self.center.set(at);
    }

    pub fn explain(&self, word: &str) -> Answer<String> {
        let list = self.all_address_words(word, false)?;
        let address: Vec<String> = list.iter().map(|w| format!("{} in {}{}", w.places, w.areas.len(), if w.cut { " CUT" } else { "" })).collect();
        let b = self.branch(word, false)?;
        let mut there = String::new();
        let mut found = Vec::new();
        for link in self.blocks_of(&b, 256 << 10).0 {
            found.extend(self.block(link)?.iter().filter(|p| p.named(word, false)).map(|p| p.id));
        }
        found.sort_unstable();
        found.dedup();
        for id in found.iter().take(if found.len() < 6 { 6 } else { 0 }) {
            let p = self.place(*id)?.ok_or(Stop::Damaged)?;
            there += &format!(" [{id} in area {:?} flags {} at {} {}]", self.pack.area_of(*id), p.doc.flags, model::dec_coord(p.doc.lon), model::dec_coord(p.doc.lat));
        }
        for i in self.near(20_000) {
            let h = self.header(i)?;
            let mut lists = Vec::new();
            for b in h.with_word(text::prefix_term(word), false) {
                lists.push(self.bucket(&h, b.link)?);
            }
            there += &format!(" | {} there", lists.iter().flat_map(|l| l.iter()).filter(|p| p.named(word, false)).count());
            let known = list.iter().any(|w| w.areas.iter().any(|a| a.0 as usize == i));
            let t = text::prefix_term(word);
            there += &format!(" | area {i}: {} {} {} blocks{}", if known { "listed" } else { "not listed" }, if h.addresses.has_word(word, false) { "address" } else { "no address" }, h.with_word(t, false).len(), if h.is_common(t, false, 3) { " common" } else { "" });
        }
        Ok(format!("{word}: address [{}], names ~{} kB {} complete {}{there}", address.join(","), b.about(), b.bytes / 1024, b.complete))
    }

    /// The areas around the map with about so many places.
`]],
"engine/tools/search-pack/src/main.rs":[
[`"town" | "serve")) => {`,`"town" | "serve" | "explain")) => {`],
[`                "ask" => measure::ask(`,`                "explain" => measure::explain(&file)?,
                "ask" => measure::ask(`]],
"engine/tools/search-pack/src/measure.rs":[
[`/// What whole queries load with nothing loaded:`,`/// Questions from stdin: what is known of their words.
pub fn explain(file: &Arc<File>) -> io::Result<()> {
    use owm_search::pack::{Pack, Searcher};
    let len = file.metadata()?.len();
    let mut tail = vec![0; TRAILER];
    file.read_exact_at(&mut tail, len - TRAILER as u64)?;
    let root = Trailer::parse(&tail).ok_or_else(|| io::Error::other("no pack"))?.root;
    let store = Store::new(64 << 20);
    let id = store.open(len, root);
    let read = |r: Range| {
        let mut b = vec![0; r.len];
        file.read_exact_at(&mut b, r.offset).ok().map(|()| b)
    };
    let (pack, _) = owm_store::drive(&store, &mut owm_store::retry(|s: &Store| Pack::open(s, id)), 0, read).expect("a pack");
    for q in std::io::stdin().lock().lines() {
        let line = q?;
        let mut parts = line.split('\\t');
        let q = parts.next().unwrap_or_default();
        println!("{line}");
        let at: Vec<f64> = parts.filter_map(|p| p.parse().ok()).collect();
        for w in owm_search::text::words(q) {
            let mut job = owm_store::retry(|s: &Store| {
                let e = Searcher::new(&pack, s);
                e.look_from(at.first().copied().zip(at.get(1).copied()));
                e.explain(&w)
            });
            println!("    {}", owm_store::drive(&store, &mut job, 0, read).map_or("-".into(), |x| x.0));
        }
    }
    Ok(())
}

/// What whole queries load with nothing loaded:`]]};
