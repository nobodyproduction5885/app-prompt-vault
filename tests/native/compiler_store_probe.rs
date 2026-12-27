//! Test-only process host for the production Node/native filesystem protocol.
#[path = "../../src-tauri/src/compiler_store.rs"]
mod compiler_store;
use std::io::{Read, Write};
use std::path::Path;

fn run() -> Result<(), String> {
    let arguments: Vec<String> = std::env::args().collect();
    let directory = Path::new(arguments.get(2).ok_or("directory required")?);
    match arguments.get(1).map(String::as_str) {
        Some("hold") => {
            let _lock = compiler_store::MutationLock::acquire(directory)?;
            println!("locked");
            std::io::stdout().flush().map_err(|_| "flush failed")?;
            let mut release = String::new();
            std::io::stdin()
                .read_line(&mut release)
                .map_err(|_| "release failed")?;
            Ok(())
        }
        Some("save") => {
            let mut content = String::new();
            std::io::stdin()
                .read_to_string(&mut content)
                .map_err(|_| "input failed")?;
            compiler_store::validate_content(&content)?;
            compiler_store::save(directory, &content, compiler_store::validate_transition)
        }
        Some("clear") => compiler_store::clear(directory),
        _ => Err("unsupported test operation".into()),
    }
}
fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
