use super::*;

#[test]
fn classifies_known_desktop_cli_and_unknown_processes() {
    let inputs = vec![
        "chrome.exe".into(),
        "msedge.exe".into(),
        "firefox".into(),
        "Safari".into(),
        "Postman".into(),
        "curl".into(),
        "python3".into(),
        "node".into(),
        "java".into(),
        "go".into(),
        "dockerd".into(),
        "my-custom-service".into(),
    ];
    let icons = resolve_process_icons(&inputs);
    assert_eq!(icons.len(), inputs.len());
    assert_eq!((icons[0].display_name.as_str(), icons[0].category.as_str()), ("Google Chrome", "browser"));
    assert_eq!((icons[1].display_name.as_str(), icons[1].category.as_str()), ("Microsoft Edge", "browser"));
    assert_eq!((icons[2].display_name.as_str(), icons[2].category.as_str()), ("Mozilla Firefox", "browser"));
    assert_eq!((icons[3].display_name.as_str(), icons[3].category.as_str()), ("Safari", "browser"));
    assert_eq!((icons[4].display_name.as_str(), icons[4].category.as_str()), ("Postman", "api-tool"));
    assert_eq!((icons[5].display_name.as_str(), icons[5].category.as_str()), ("cURL", "cli"));
    assert_eq!((icons[6].display_name.as_str(), icons[6].category.as_str()), ("Python", "runtime"));
    assert_eq!((icons[7].display_name.as_str(), icons[7].category.as_str()), ("Node.js", "runtime"));
    assert_eq!((icons[8].display_name.as_str(), icons[8].category.as_str()), ("Java", "runtime"));
    assert_eq!((icons[9].display_name.as_str(), icons[9].category.as_str()), ("Go", "runtime"));
    assert_eq!((icons[10].display_name.as_str(), icons[10].category.as_str()), ("Docker", "container"));
    assert_eq!((icons[11].display_name.as_str(), icons[11].category.as_str()), ("my-custom-service", "app"));

    for icon in &icons {
        assert!(icon.badge_svg_data_uri.starts_with("data:image/svg+xml;base64,"));
        assert!(icon.accent_color.starts_with('#'));
    }
    let again = resolve_process_icons(&["my-custom-service".into()]);
    assert_eq!(again[0].accent_color, icons[11].accent_color);
    assert_eq!(again[0].badge_svg_data_uri, icons[11].badge_svg_data_uri);
}

#[test]
fn serializes_process_icon_info_in_camel_case() {
    let icons = resolve_process_icons(&["curl".into()]);
    let json = serde_json::to_string(&icons[0]).expect("json");
    assert!(json.contains("\"processName\":\"curl\""));
    assert!(json.contains("\"displayName\":\"cURL\""));
    assert!(json.contains("\"accentColor\":\"#073551\""));
    assert!(json.contains("\"badgeSvgDataUri\":\"data:image/svg+xml;base64,"));
}
