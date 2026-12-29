//! All records of a large store, made on several machines: `owm-places prepare` on one, `share` on each, `join` on one.
//! The result is byte for byte that of [`living::build`], which has the same three parts.

use std::io::{self, BufRead, Read, Write};

use owm_living::cell::Cell;
use owm_living::kv::Section;
use owm_living::store::Store;

use crate::living::{self, Counted, Settings, VERSION};

/// So many neighbouring pieces go to one machine together: they read the same around them. Few enough that each
/// machine gets some of every city.
const TOGETHER: usize = if cfg!(test) { 1 } else { 64 };
/// So many postcodes or towns are packed together: all of a continent's could be more than a block may hold.
const POSTCODES_TOGETHER: usize = if cfg!(test) { 2 } else { 1 << 16 };

/// What a line in a share's file is about, before its number and its bytes.
const RECORDS: u8 = 1;
const POSTCODES: u8 = 2;
const END: u8 = 3;
const TOWNS: u8 = 4;

fn wrong(what: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

/// The first line of a share's file: only shares of one preparation and program fit together.
fn title(prepared: u64, share: usize, of: usize) -> String {
    format!("owm-places share {share}/{of} version {VERSION} prepared {prepared}\n")
}

fn write(out: &mut impl Write, what: u8, number: u64, data: &[u8]) -> io::Result<()> {
    out.write_all(&[what])?;
    out.write_all(&number.to_le_bytes())?;
    out.write_all(&(data.len() as u64).to_le_bytes())?;
    out.write_all(data)
}

fn read(from: &mut impl Read) -> io::Result<(u8, u64, Vec<u8>)> {
    let (mut what, mut number, mut len) = ([0], [0; 8], [0; 8]);
    from.read_exact(&mut what)?;
    from.read_exact(&mut number)?;
    from.read_exact(&mut len)?;
    let len = u64::from_le_bytes(len);
    let mut data = vec![];
    if from.take(len).read_to_end(&mut data)? as u64 != len {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok((what[0], u64::from_le_bytes(number), data))
}

/// Makes the records of every `of`th group of pieces, beginning with number `share` (from 1), of a store that is prepared.
pub fn share(store: &Store, settings: &Settings, share: usize, of: usize, out: &mut impl Write) -> io::Result<()> {
    if share == 0 || share > of {
        return Err(wrong(format!("there is no share {share} of {of}")));
    }
    let prepared = living::prepared(store)?;
    let pieces = living::pieces(store);
    let mine = pieces.chunks(TOGETHER).skip(share - 1).step_by(of).flatten().copied().collect::<Vec<_>>();
    out.write_all(title(prepared, share, of).as_bytes())?;
    let mut counted = Counted::default();
    living::make(store, &mine, settings, |piece, block, some| {
        counted.join(some);
        if block.is_empty() { Ok(()) } else { write(out, RECORDS, piece.0, &block) }
    })?;
    for some in counted.postcodes.iter().collect::<Vec<_>>().chunks(POSTCODES_TOGETHER) {
        write(out, POSTCODES, 0, &living::encode_sums(some.iter().copied())?)?;
    }
    for some in counted.towns.iter().collect::<Vec<_>>().chunks(POSTCODES_TOGETHER) {
        write(out, TOWNS, 0, &living::encode_towns(some.iter().copied())?)?;
    }
    write(out, END, mine.len() as u64, &[])
}

/// Puts all shares into the store they were made from, and makes the postcodes. The caller commits.
pub fn join(store: &mut Store, mut shares: Vec<impl BufRead>) -> io::Result<()> {
    let prepared = living::prepared(store)?;
    let mut there = vec![];
    for share in &mut shares {
        let mut line = String::new();
        share.take(200).read_line(&mut line)?;
        there.push(line);
    }
    let of = shares.len();
    let mut wanted: Vec<String> = (1..=of).map(|n| title(prepared, n, of)).collect();
    wanted.sort();
    let mut sorted = there.clone();
    sorted.sort();
    if sorted != wanted {
        return Err(wrong(format!("these shares don't make a whole of this store: {there:?}")));
    }
    let mut writer = store.kv.start_pack()?;
    let mut counted = Counted::default();
    let mut made = 0;
    let mut next = shares.iter_mut().map(read).collect::<io::Result<Vec<_>>>()?;
    // (a pack is written in the order of its keys)
    while let Some(first) = (0..of).filter(|n| next[*n].0 == RECORDS).min_by_key(|n| next[*n].1) {
        let (_, piece, block) = std::mem::replace(&mut next[first], read(&mut shares[first])?);
        writer.add((Section::Records, Cell(piece).0), &block)?;
    }
    for (share, mut one) in shares.iter_mut().zip(next) {
        while [POSTCODES, TOWNS].contains(&one.0) {
            counted.join(match one.0 {
                POSTCODES => Counted { postcodes: living::decode_sums(&one.2)?, ..Default::default() },
                _ => Counted { towns: living::decode_towns(&one.2)?, ..Default::default() },
            });
            one = read(share)?;
        }
        if one.0 != END {
            return Err(wrong("a share has something else at its end".into()));
        }
        made += one.1;
    }
    let pieces = living::pieces(store).len() as u64;
    if made != pieces {
        return Err(wrong(format!("the shares have {made} pieces, the store {pieces}")));
    }
    living::finish(store, writer, &counted)
}
