export default {"engine/crates/owm-search/src/pack/mod.rs":[
[`        pending.check()?;
        Ok(more)`,`        pending.check()?;
        eprintln!("  town round {round} more {more} found {:?} towns {towns:?} areas {}", found.iter().map(|f| (f.0, f.1.len())).collect::<Vec<_>>(), self.pack.areas.len());
        Ok(more)`],
[`            looked_at = lists.len();
`,`            looked_at = lists.len();
            eprintln!("  candidates {:?} round {round} more {more} out {} whole {whole:?} streets {} name {} cells {}", ask.words.iter().map(|w| (w.word, w.part as u8)).collect::<Vec<_>>(), out.len(), ask.streets, ask.one_in_name, ask.cells.is_some());
`]],
"engine/tools/search-pack/src/build.rs":[
[`                    by_pack += u32::from(found(&answers[0].1).contains(&id));
`,`                    by_pack += u32::from(found(&answers[0].1).contains(&id));
                    eprintln!("ASKED {i} {} {} found {}", name(i).0, name(i).1, found(&answers[0].1).contains(&id));
`]]};
