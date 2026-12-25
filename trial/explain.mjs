// what the pack knows of each word: a command of the tool for this trial only
export default {
"engine/crates/owm-search/src/pack/mod.rs":[
[`    /// The areas around the map with about so many places.
`,`    /// What is known of a word (for the trial).
    pub fn explain(&self, word: &str) -> Answer<String> {
        let list = self.all_address_words(word, false)?;
        let address: Vec<String> = list.iter().map(|w| format!("{} in {}{}", w.places, w.areas.len(), if w.cut { " CUT" } else { "" })).collect();
        let b = self.branch(word, false)?;
        Ok(format!("{word}: address [{}], names ~{} kB {} complete {}", address.join(","), b.about(), b.bytes / 1024, b.complete))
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
        let q = q?;
        println!("{q}");
        for w in owm_search::text::words(&q) {
            let mut job = owm_store::retry(|s: &Store| Searcher::new(&pack, s).explain(&w));
            println!("    {}", owm_store::drive(&store, &mut job, 0, read).map_or("-".into(), |x| x.0));
        }
    }
    Ok(())
}

/// What whole queries load with nothing loaded:`]]};
