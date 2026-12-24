use std::fs::File;
use std::io::{self, BufReader};
use std::process::ExitCode;

use address_lab::judge::{ASKED, Register, Table, count, held_back};
use address_lab::row::{self, FIELDS, Row, Sort};

const USAGE: &str = "address-lab: addresses for an OSM extract, and how good they are

  score <register.tsv> <dump.jsonl>            Photon's dump against a register
  misses <register.tsv> <dump.jsonl> <field>   what it has wrong (never from the held-back third)";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        ["score", register, dump] => score(register, dump),
        ["misses", register, dump, field] => misses(register, dump, field),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

fn open(path: &str) -> io::Result<BufReader<File>> {
    Ok(BufReader::with_capacity(1 << 20, File::open(path)?))
}

fn score(register: &str, dump: &str) -> io::Result<()> {
    let register = Register::read(open(register)?)?;
    let mut tables = [Table::new(), Table::new()];
    row::read_dump(open(dump)?, |row, _| {
        let verdict = register.judge(&row, &register.witnesses(&row));
        count(&mut tables[usize::from(held_back(row.at))], row.sort, &verdict);
    })?;
    for (name, table) in ["seen", "held back"].iter().zip(&tables) {
        println!("{name}");
        print(table);
    }
    Ok(())
}

fn print(table: &Table) {
    for ((sort, field), s) in table.iter().filter(|(_, s)| s.all() > 0) {
        println!(
            "  {:6} {:15} {:7.3} %  of {:7}  wrong {:6}  missing {:6}",
            format!("{sort:?}"),
            ASKED[*field],
            100.0 * s.share(),
            s.all(),
            s.wrong,
            s.missing
        );
    }
}

/// A row in one line, for reading.
fn line(row: &Row) -> String {
    let mut out = format!("{} {:?} {} pc={}", row.id, row.sort, row.number.as_deref().unwrap_or(""), row.postcode.as_deref().unwrap_or(""));
    for (name, values) in FIELDS.iter().zip(&row.parts).filter(|(_, v)| !v.is_empty()) {
        let mut values = values.clone();
        values.sort();
        values.dedup();
        out += &format!(" {name}={}", values.join("|"));
    }
    out
}

fn misses(register: &str, dump: &str, field: &str) -> io::Result<()> {
    let register = Register::read(open(register)?)?;
    let field = ASKED.iter().position(|f| *f == field).unwrap_or(0);
    row::read_dump(open(dump)?, |row, _| {
        let witnesses = register.witnesses(&row);
        if let (Some(Err(_)), false) = (register.judge(&row, &witnesses)[field], held_back(row.at)) {
            if row.sort == Sort::Other {
                return;
            }
            let t = witnesses[0];
            println!(
                "{}\n    register: {} {} | {} | {} | {}",
                line(&row),
                t.street.join("|"),
                t.number,
                t.postcode,
                t.place.join("|"),
                t.municipality.join("|")
            );
        }
    })
}
