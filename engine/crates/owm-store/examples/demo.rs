//! Writes a small pack to try a host with: `cargo run --features write --example demo -- FILE`.
use owm_store::{Codec, Kind, PackWriter};

fn main() -> std::io::Result<()> {
    let path = std::env::args().nth(1).expect("a file name");
    let mut w = PackWriter::new(std::io::BufWriter::new(std::fs::File::create(path)?));
    w.section("names", 1, Kind::Dense, Codec::Deflate);
    for i in 0..5000 {
        w.block(i, format!("name {i} ").repeat(300).as_bytes())?;
    }
    let built = w.finish()?;
    println!("{} {}", built.len, built.root);
    Ok(())
}
