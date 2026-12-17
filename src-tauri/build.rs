use std::path::PathBuf;

/// Release builds must embed the vendor's production license public key; otherwise anyone
/// could mint keys with the published DEV seed. Set `APIFORGE_ALLOW_DEV_LICENSE_KEY=1` only
/// for internal test builds.
fn enforce_license_pubkey() {
    println!("cargo:rerun-if-env-changed=APIFORGE_LICENSE_PUBKEY");
    println!("cargo:rerun-if-env-changed=APIFORGE_ALLOW_DEV_LICENSE_KEY");
    let pubkey = std::env::var("APIFORGE_LICENSE_PUBKEY").unwrap_or_default();
    if !pubkey.is_empty() {
        let valid = pubkey.len() == 64 && pubkey.chars().all(|c| c.is_ascii_hexdigit());
        assert!(
            valid,
            "APIFORGE_LICENSE_PUBKEY must be 64 hex chars (run `node scripts/license-tool.mjs keygen`)"
        );
        return;
    }
    let is_release = std::env::var("PROFILE").is_ok_and(|p| p == "release");
    let allow_dev = std::env::var("APIFORGE_ALLOW_DEV_LICENSE_KEY").is_ok_and(|v| v == "1");
    if is_release && !allow_dev {
        panic!(
            "Release build without APIFORGE_LICENSE_PUBKEY. Generate a key pair with \
             `node scripts/license-tool.mjs keygen` and set the public key as an env var / CI secret."
        );
    }
}

fn main() {
    enforce_license_pubkey();
    let mut attrs = tauri_build::Attributes::new();
    let icon_src = PathBuf::from("icons/icon.ico");
    println!("cargo:rerun-if-changed={}", icon_src.display());
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        if icon_src.exists() {
            let icon_dst = PathBuf::from(out_dir).join("icon.ico");
            if std::fs::copy(&icon_src, &icon_dst).is_ok() {
                attrs = attrs.windows_attributes(
                    tauri_build::WindowsAttributes::new().window_icon_path(icon_dst),
                );
            }
        }
    }
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
