fn main() {
    // NDK r27 and older default to 4 KB. Keep both ELF LOAD and RELRO
    // segments compatible with Android devices using 16 KB memory pages.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg=-Wl,-z,common-page-size=16384");
    }
  tauri_build::build()
}
