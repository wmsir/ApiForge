use serde_json::Value;

use super::*;

#[test]
fn exports_complete_mv3_extension_bundle() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("apiforge-ext");
    let res = export_browser_extension_bundle(BrowserExtExportRequest {
        output_dir: target.to_string_lossy().into_owned(),
        companion_port: 19090,
        companion_pin: "482910".into(),
    })
    .expect("export bundle");

    assert!(res.ok);
    assert_eq!(
        res.files,
        vec![
            "manifest.json".to_string(),
            "popup.html".to_string(),
            "popup.js".to_string(),
            "background.js".to_string(),
            "README.txt".to_string(),
        ]
    );

    let manifest_raw = std::fs::read_to_string(target.join("manifest.json")).expect("read manifest");
    let manifest: Value = serde_json::from_str(&manifest_raw).expect("valid manifest json");
    assert_eq!(manifest["manifest_version"], 3);
    assert_eq!(manifest["background"]["service_worker"], "background.js");
    let perms = manifest["permissions"].as_array().expect("permissions array");
    assert!(perms.iter().any(|p| p == "cookies"));
    assert!(perms.iter().any(|p| p == "proxy"));

    let popup_html = std::fs::read_to_string(target.join("popup.html")).expect("read popup.html");
    assert!(popup_html.contains("19090") && popup_html.contains("482910") && popup_html.contains("popup.js"));

    let popup_js = std::fs::read_to_string(target.join("popup.js")).expect("read popup.js");
    assert!(popup_js.contains("chrome.cookies.getAll"));
    assert!(popup_js.contains("/api/companion/traffic"));
    assert!(popup_js.contains("19090") && popup_js.contains("482910"));

    let bg_js = std::fs::read_to_string(target.join("background.js")).expect("read background.js");
    assert!(bg_js.contains("chrome.proxy.settings.set"));

    let readme = std::fs::read_to_string(target.join("README.txt")).expect("read README");
    assert!(readme.contains("chrome://extensions") && readme.contains("19090"));
}

#[test]
fn rejects_path_traversal_and_bad_pin() {
    let err = export_browser_extension_bundle(BrowserExtExportRequest {
        output_dir: "../escape/ext".into(),
        companion_port: 18988,
        companion_pin: "123456".into(),
    });
    assert!(err.is_err());

    let empty = export_browser_extension_bundle(BrowserExtExportRequest {
        output_dir: "   ".into(),
        companion_port: 18988,
        companion_pin: "123456".into(),
    });
    assert!(empty.is_err());

    let dir = tempfile::tempdir().expect("tempdir");
    let bad_pin = export_browser_extension_bundle(BrowserExtExportRequest {
        output_dir: dir.path().join("ok").to_string_lossy().into_owned(),
        companion_port: 18988,
        companion_pin: "bad\"pin<script>".into(),
    });
    assert!(bad_pin.is_err());
}
