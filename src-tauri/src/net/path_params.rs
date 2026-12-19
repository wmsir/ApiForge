use std::collections::HashMap;

use crate::models::KeyValueItem;

/// Percent-encodes a single URL path segment per RFC 3986 unreserved characters.
/// Prevents path traversal (`../`) or query/fragment injection (`?`, `#`) via path parameters.
pub fn percent_encode_path_segment(value: &str) -> String {
    if value == "." {
        return "%2E".to_string();
    }
    if value == ".." {
        return "%2E%2E".to_string();
    }
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Substitutes `:key` and `{key}` placeholders in the URL path portion only (never touches
/// authority ports like `:8080`, query/fragment, or double-brace `{{envVar}}` tokens).
pub fn apply_path_params(url: &str, path_params: &[KeyValueItem]) -> String {
    let map: HashMap<&str, &str> = path_params
        .iter()
        .filter(|p| p.enabled && !p.key.trim().is_empty())
        .map(|p| (p.key.trim(), p.value.as_str()))
        .collect();
    if map.is_empty() {
        return url.to_string();
    }

    let qf_idx = url.find(['?', '#']).unwrap_or(url.len());
    let (before_qf, qf_suffix) = url.split_at(qf_idx);

    let (prefix, path) = if let Some(scheme_pos) = before_qf.find("://") {
        let after_scheme = scheme_pos + 3;
        match before_qf[after_scheme..].find('/') {
            Some(rel) => before_qf.split_at(after_scheme + rel),
            None => return url.to_string(),
        }
    } else {
        ("", before_qf)
    };

    let mut rendered_path = String::with_capacity(path.len());
    for (idx, seg) in path.split('/').enumerate() {
        if idx > 0 {
            rendered_path.push('/');
        }
        rendered_path.push_str(&substitute_segment(seg, &map));
    }

    let mut result = String::with_capacity(prefix.len() + rendered_path.len() + qf_suffix.len());
    result.push_str(prefix);
    result.push_str(&rendered_path);
    result.push_str(qf_suffix);
    result
}

fn substitute_segment(seg: &str, map: &HashMap<&str, &str>) -> String {
    if let Some(rest) = seg.strip_prefix(':') {
        if let Some(val) = map.get(rest) {
            return percent_encode_path_segment(val);
        }
        let ident_end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(rest.len());
        if ident_end > 0 {
            if let Some(val) = map.get(&rest[..ident_end]) {
                let mut out = percent_encode_path_segment(val);
                out.push_str(&substitute_braces(&rest[ident_end..], map));
                return out;
            }
        }
    }
    substitute_braces(seg, map)
}

fn substitute_braces(input: &str, map: &HashMap<&str, &str>) -> String {
    if !input.contains('{') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                if let Some(rel_end) = input[i + 2..].find("}}") {
                    let end = i + 2 + rel_end + 2;
                    out.push_str(&input[i..end]);
                    i = end;
                    continue;
                }
            } else if let Some(rel_end) = input[i + 1..].find('}') {
                let inner = &input[i + 1..i + 1 + rel_end];
                if !inner.contains('{') {
                    if let Some(val) = map.get(inner.trim()) {
                        out.push_str(&percent_encode_path_segment(val));
                        i += rel_end + 2;
                        continue;
                    }
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}
