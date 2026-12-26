use serde_json::Value;

pub(super) fn strip_comments(src: &str) -> String {
    let (chars, mut out, mut i, mut q) = (src.chars().collect::<Vec<_>>(), String::with_capacity(src.len()), 0usize, None::<char>);
    while i < chars.len() {
        let ch = chars[i];
        if let Some(qt) = q {
            out.push(ch);
            if ch == '\\' && i + 1 < chars.len() { i += 1; out.push(chars[i]); } else if ch == qt { q = None; }
            i += 1; continue;
        }
        if matches!(ch, '\'' | '"' | '`') { q = Some(ch); out.push(ch); i += 1; continue; }
        if ch == '/' && chars.get(i + 1) == Some(&'/') { while i < chars.len() && chars[i] != '\n' { i += 1; } continue; }
        if ch == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2; while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') { i += 1; }
            i = (i + 2).min(chars.len()); continue;
        }
        out.push(ch); i += 1;
    }
    out
}

pub(super) fn find_matching_delim(s: &str, open_pos: usize, open: char, close: char) -> Option<usize> {
    let (mut depth, mut q, mut esc) = (0usize, None::<char>, false);
    for (off, ch) in s[open_pos..].char_indices() {
        if let Some(qt) = q { if esc { esc = false; } else if ch == '\\' { esc = true; } else if ch == qt { q = None; } continue; }
        if matches!(ch, '\'' | '"' | '`') { q = Some(ch); continue; }
        if ch == open { depth += 1; } else if ch == close { depth -= 1; if depth == 0 { return Some(open_pos + off); } }
    }
    None
}

pub(super) fn split_top_level(s: &str, sep: char) -> Vec<String> {
    let (mut out, mut cur, mut depth, mut q, mut esc) = (Vec::new(), String::new(), 0usize, None::<char>, false);
    for ch in s.chars() {
        if let Some(qt) = q { cur.push(ch); if esc { esc = false; } else if ch == '\\' { esc = true; } else if ch == qt { q = None; } continue; }
        match ch {
            '\'' | '"' | '`' => { q = Some(ch); cur.push(ch); }
            '(' | '[' | '{' => { depth += 1; cur.push(ch); }
            ')' | ']' | '}' => { depth = depth.saturating_sub(1); cur.push(ch); }
            c if depth == 0 && (c == sep || (sep == ';' && c == '\n')) => { if !cur.trim().is_empty() { out.push(cur.trim().to_string()); } cur.clear(); }
            _ => cur.push(ch),
        }
    }
    if !cur.trim().is_empty() { out.push(cur.trim().to_string()); }
    out
}

pub(super) fn unquote(raw: &str) -> Option<String> {
    let (t, b) = (raw.trim(), raw.trim().as_bytes());
    if b.len() < 2 || !matches!(b[0], b'"' | b'\'' | b'`') || b[0] != b[b.len() - 1] { return None; }
    let (mut out, mut chars) = (String::new(), t[1..t.len() - 1].chars());
    while let Some(c) = chars.next() {
        if c == '\\' { match chars.next() { Some('n') => out.push('\n'), Some('t') => out.push('\t'), Some('r') => out.push('\r'), Some(o) => out.push(o), None => {} } }
        else { out.push(c); }
    }
    Some(out)
}

pub(super) fn value_to_text(v: &Value) -> String { match v { Value::Null => String::new(), Value::String(s) => s.clone(), Value::Number(n) => n.to_string(), Value::Bool(b) => b.to_string(), o => o.to_string() } }
pub(super) fn value_to_f64(v: &Value) -> Option<f64> { match v { Value::Number(n) => n.as_f64(), Value::String(s) => s.trim().parse().ok(), _ => None } }
pub(super) fn is_truthy(v: &Value) -> bool { match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0), Value::String(s) => !s.is_empty() && s != "0" && s != "false", _ => true } }

pub(super) fn traverse_path(root: &Value, path: &str) -> Value {
    let mut cur = root;
    let rest = path.trim().trim_start_matches('.');
    if rest.is_empty() { return cur.clone(); }
    for seg in rest.split('.') {
        if let Some((head, tail)) = seg.split_once('[') {
            if !head.is_empty() { cur = match cur.get(head) { Some(v) => v, None => return Value::Null }; }
            for part in tail.split('[') {
                let idx_s = part.trim_end_matches(']').trim();
                let next = if let Some(k) = unquote(idx_s) { cur.get(&k) } else if let Ok(i) = idx_s.parse::<usize>() { cur.get(i) } else { None };
                match next { Some(v) => cur = v, None => return Value::Null }
            }
        } else if seg == "length" {
            return match cur { Value::Array(a) => Value::from(a.len() as u64), Value::String(s) => Value::from(s.chars().count() as u64), Value::Object(m) => Value::from(m.len() as u64), _ => Value::Null };
        } else { cur = match cur.get(seg) { Some(v) => v, None => return Value::Null }; }
    }
    cur.clone()
}

pub(super) fn next_stmt_end(s: &str, from: usize) -> usize {
    let (mut depth, mut q, mut esc) = (0usize, None::<char>, false);
    for (off, ch) in s[from..].char_indices() {
        if let Some(qt) = q { if esc { esc = false; } else if ch == '\\' { esc = true; } else if ch == qt { q = None; } continue; }
        match ch {
            '\'' | '"' | '`' => q = Some(ch),
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            ';' | '\n' if depth == 0 => return from + off,
            _ => {}
        }
    }
    s.len()
}
