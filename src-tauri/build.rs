fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().plugin(
        "cf-bridge",
        tauri_build::InlinedPlugin::new().commands(&["cf_result"]),
    ))
    .expect("failed to run tauri-build");
}
