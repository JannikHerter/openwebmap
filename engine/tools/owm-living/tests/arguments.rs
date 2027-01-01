//! What the program makes of its arguments.

use std::process::Command;

#[test]
fn a_file_in_the_place_of_the_memory_is_an_error() {
    let store = std::env::temp_dir().join(format!("owm-arguments-{}", std::process::id()));
    let run = Command::new(env!("CARGO_BIN_EXE_owm-living"))
        .args(["build", "a.osm.pbf"])
        .arg(&store)
        .args(["b.osm.pbf", "c.osm.pbf"])
        .output()
        .unwrap();
    assert!(!run.status.success());
    let said = String::from_utf8_lossy(&run.stderr);
    assert!(said.contains("not a number of MB: b.osm.pbf"), "{said}");
    assert!(!store.exists());
}
