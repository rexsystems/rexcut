// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 3 && args[1] == "render" {
        if let Err(e) = rexcut_lib::cli_render(&args[2]) {
            eprintln!("render failed: {e}");
            std::process::exit(1);
        }
        return;
    }
    rexcut_lib::run()
}
