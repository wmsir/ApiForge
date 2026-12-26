use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIconInfo {
    pub process_name: String,
    pub display_name: String,
    pub category: String,
    pub accent_color: String,
    pub executable_path: Option<String>,
    pub badge_svg_data_uri: String,
}

struct ProcessMeta {
    display: &'static str,
    category: &'static str,
    color: &'static str,
    glyph: &'static str,
}

fn encode_base64_std(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let (chunks, rem) = bytes.as_chunks::<3>();
    for c in chunks {
        let t = (u32::from(c[0]) << 16) | (u32::from(c[1]) << 8) | u32::from(c[2]);
        out.push(TABLE[((t >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(t & 0x3F) as usize] as char);
    }
    if !rem.is_empty() {
        let b0 = u32::from(rem[0]);
        let b1 = if rem.len() > 1 { u32::from(rem[1]) } else { 0 };
        let t = (b0 << 16) | (b1 << 8);
        out.push(TABLE[((t >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 12) & 0x3F) as usize] as char);
        out.push(if rem.len() > 1 { TABLE[((t >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push('=');
    }
    out
}

fn normalize_stem(raw: &str) -> String {
    let base = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
    let lower = base.to_ascii_lowercase();
    lower
        .strip_suffix(".exe")
        .or_else(|| lower.strip_suffix(".app"))
        .or_else(|| lower.strip_suffix(".bin"))
        .unwrap_or(&lower)
        .to_string()
}

fn classify_process(stem: &str) -> Option<ProcessMeta> {
    if stem.contains("chrome") {
        return Some(ProcessMeta { display: "Google Chrome", category: "browser", color: "#4285F4", glyph: "CH" });
    }
    if stem.contains("msedge") || stem == "edge" {
        return Some(ProcessMeta { display: "Microsoft Edge", category: "browser", color: "#0078D7", glyph: "ED" });
    }
    if stem.contains("firefox") {
        return Some(ProcessMeta { display: "Mozilla Firefox", category: "browser", color: "#FF7139", glyph: "FF" });
    }
    if stem.contains("safari") {
        return Some(ProcessMeta { display: "Safari", category: "browser", color: "#0FB5EE", glyph: "SF" });
    }
    if stem.contains("brave") {
        return Some(ProcessMeta { display: "Brave Browser", category: "browser", color: "#FB542B", glyph: "BR" });
    }
    if stem.contains("postman") {
        return Some(ProcessMeta { display: "Postman", category: "api-tool", color: "#FF6C37", glyph: "PM" });
    }
    if stem.contains("insomnia") {
        return Some(ProcessMeta { display: "Insomnia", category: "api-tool", color: "#5849BE", glyph: "IN" });
    }
    if stem.contains("apiforge") {
        return Some(ProcessMeta { display: "ApiForge", category: "api-tool", color: "#2563EB", glyph: "AF" });
    }
    if stem.contains("charles") {
        return Some(ProcessMeta { display: "Charles", category: "proxy", color: "#0EA5E9", glyph: "CL" });
    }
    if stem.contains("fiddler") {
        return Some(ProcessMeta { display: "Fiddler", category: "proxy", color: "#16A34A", glyph: "FD" });
    }
    if stem == "curl" {
        return Some(ProcessMeta { display: "cURL", category: "cli", color: "#073551", glyph: "CU" });
    }
    if stem == "wget" || stem == "http" || stem == "httpie" {
        return Some(ProcessMeta { display: "HTTP CLI", category: "cli", color: "#0D9488", glyph: "HT" });
    }
    if stem.starts_with("python") || stem == "py" {
        return Some(ProcessMeta { display: "Python", category: "runtime", color: "#3776AB", glyph: "PY" });
    }
    if stem == "node" || stem == "nodejs" || stem == "deno" || stem == "bun" {
        return Some(ProcessMeta { display: "Node.js", category: "runtime", color: "#339933", glyph: "JS" });
    }
    if stem == "java" || stem == "javaw" {
        return Some(ProcessMeta { display: "Java", category: "runtime", color: "#E76F00", glyph: "JV" });
    }
    if stem == "go" || stem == "gopls" {
        return Some(ProcessMeta { display: "Go", category: "runtime", color: "#00ADD8", glyph: "GO" });
    }
    if stem.contains("docker") {
        return Some(ProcessMeta { display: "Docker", category: "container", color: "#2496ED", glyph: "DK" });
    }
    if stem == "adb" {
        return Some(ProcessMeta { display: "ADB", category: "mobile", color: "#3DDC84", glyph: "AD" });
    }
    if stem == "code" || stem.contains("vscode") {
        return Some(ProcessMeta { display: "VS Code", category: "editor", color: "#007ACC", glyph: "VS" });
    }
    None
}

fn fallback_color(seed: &str) -> &'static str {
    const PALETTE: &[&str] = &[
        "#6366F1", "#8B5CF6", "#EC4899", "#F59E0B", "#10B981", "#06B6D4", "#3B82F6", "#EF4444",
    ];
    let hash = seed.bytes().fold(5381usize, |acc, b| acc.wrapping_mul(33).wrapping_add(usize::from(b)));
    PALETTE[hash % PALETTE.len()]
}

fn monogram_for(name: &str) -> String {
    let chars: Vec<char> = name.chars().filter(|c| c.is_ascii_alphanumeric()).take(2).collect();
    if chars.is_empty() {
        "AP".into()
    } else {
        chars.into_iter().collect::<String>().to_ascii_uppercase()
    }
}

fn build_badge_svg_uri(accent_color: &str, glyph: &str) -> String {
    let safe_glyph: String = glyph.chars().filter(|c| c.is_ascii_alphanumeric()).take(2).collect();
    let label = if safe_glyph.is_empty() { "AP" } else { &safe_glyph };
    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\">\
         <rect width=\"24\" height=\"24\" rx=\"6\" fill=\"{accent_color}\"/>\
         <text x=\"12\" y=\"15.5\" text-anchor=\"middle\" font-family=\"system-ui,sans-serif\" \
         font-size=\"10\" font-weight=\"700\" fill=\"#FFFFFF\">{label}</text></svg>"
    );
    format!("data:image/svg+xml;base64,{}", encode_base64_std(svg.as_bytes()))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn resolve_executable_path(raw: &str) -> Option<String> {
    let base = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty()
        || !base.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return None;
    }
    let path_var = std::env::var_os("PATH")?;
    #[allow(unused_mut)]
    let mut candidates = vec![base.to_string()];
    #[cfg(target_os = "windows")]
    if !base.to_ascii_lowercase().ends_with(".exe") {
        candidates.push(format!("{base}.exe"));
    }
    for dir in std::env::split_paths(&path_var) {
        for cand in &candidates {
            let full = dir.join(cand);
            if full.is_file() {
                return Some(full.to_string_lossy().into_owned());
            }
        }
    }
    None
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn resolve_executable_path(_raw: &str) -> Option<String> {
    None
}

/// Classifies captured process names, resolves local executable paths when available, and generates crisp SVG badge URIs.
pub fn resolve_process_icons(processes: &[String]) -> Vec<ProcessIconInfo> {
    processes
        .iter()
        .map(|raw| {
            let process_name = raw.trim().to_string();
            let stem = normalize_stem(&process_name);
            let executable_path = resolve_executable_path(&process_name);
            if let Some(meta) = classify_process(&stem) {
                ProcessIconInfo {
                    process_name,
                    display_name: meta.display.into(),
                    category: meta.category.into(),
                    accent_color: meta.color.into(),
                    executable_path,
                    badge_svg_data_uri: build_badge_svg_uri(meta.color, meta.glyph),
                }
            } else {
                let display_name = if stem.is_empty() { "Unknown Process".into() } else { process_name.clone() };
                let color = fallback_color(&stem);
                let glyph = monogram_for(&stem);
                ProcessIconInfo {
                    process_name,
                    display_name,
                    category: "app".into(),
                    accent_color: color.into(),
                    executable_path,
                    badge_svg_data_uri: build_badge_svg_uri(color, &glyph),
                }
            }
        })
        .collect()
}

#[cfg(test)]
#[path = "process_icon_tests.rs"]
mod tests;
