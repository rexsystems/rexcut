fn main() {
    // Used to find FFmpeg sidecars named `ffmpeg-<target-triple>` next to the executable.
    println!("cargo:rustc-env=TARGET_TRIPLE={}", std::env::var("TARGET").unwrap());
    tauri_build::build()
}
