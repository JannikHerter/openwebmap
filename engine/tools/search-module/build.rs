//! Addresses in the module as short as they are, not each in 5 bytes for the linker to fill in: 48 kB
//! less, 4 kB with Brotli.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    // (not with debug information, whose addresses would be wrong)
    let debug = std::env::var("DEBUG").is_ok_and(|v| v != "false" && v != "0" && v != "none");
    if std::env::var("CARGO_CFG_TARGET_ARCH").is_ok_and(|a| a == "wasm32") && !debug {
        println!("cargo::rustc-link-arg-cdylib=--compress-relocations");
    }
}
