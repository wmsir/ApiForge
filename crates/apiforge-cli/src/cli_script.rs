use std::collections::HashMap;

use apiforge_core::models::{AssertionKind, AssertionResult, EnvVariable, KeyValueItem};
use apiforge_core::net::redact::now_ms;
use apiforge_core::net::runner::upsert_env_var;
use serde_json::Value;

#[derive(Debug, Default)]
pub struct ScriptEvalContext<'a> { pub status: Option<u16>, pub body: &'a str, pub headers: &'a [KeyValueItem], pub duration_ms: u64 }

#[derive(Debug, Default)]
pub struct ScriptEvalOutcome { pub assertions: Vec<AssertionResult> }

struct EvalState<'a> { ctx: &'a ScriptEvalContext<'a>, parsed_json: Option<Value>, locals: HashMap<String, Value>, assertions: Vec<AssertionResult> }

fn strip_comments(src: &str) -> String {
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
fn find_matching_delim(s: &str, open_pos: usize, open: char, close: char) -> Option<usize> {
    let (mut depth, mut q, mut esc) = (0usize, None::<char>, false);
    for (off, ch) in s[open_pos..].char_indices() {
        if let Some(qt) = q { if esc { esc = false; } else if ch == '\\' { esc = true; } else if ch == qt { q = None; } continue; }
        if matches!(ch, '\'' | '"' | '`') { q = Some(ch); continue; }
        if ch == open { depth += 1; } else if ch == close { depth -= 1; if depth == 0 { return Some(open_pos + off); } }
    }
    None
}
fn split_top_level(s: &str, sep: char) -> Vec<String> {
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
fn unquote(raw: &str) -> Option<String> {
    let (t, b) = (raw.trim(), raw.trim().as_bytes());
    if b.len() < 2 || !matches!(b[0], b'"' | b'\'' | b'`') || b[0] != b[b.len() - 1] { return None; }
    let (mut out, mut chars) = (String::new(), t[1..t.len() - 1].chars());
    while let Some(c) = chars.next() {
        if c == '\\' { match chars.next() { Some('n') => out.push('\n'), Some('t') => out.push('\t'), Some('r') => out.push('\r'), Some(o) => out.push(o), None => {} } }
        else { out.push(c); }
    }
    Some(out)
}
fn value_to_text(v: &Value) -> String { match v { Value::Null => String::new(), Value::String(s) => s.clone(), Value::Number(n) => n.to_string(), Value::Bool(b) => b.to_string(), o => o.to_string() } }

fn traverse_path(root: &Value, path: &str) -> Value {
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

fn eval_expr(expr: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> Value {
    let t = expr.trim().trim_end_matches(';').trim();
    if let Some(s) = unquote(t) { return Value::String(s); }
    match t {
        "true" => return Value::Bool(true), "false" => return Value::Bool(false),
        "null" | "undefined" => return Value::Null, "Date.now()" => return Value::from(now_ms()),
        "pm.response.code" | "pm.response.status" => return st.ctx.status.map(Value::from).unwrap_or(Value::Null),
        "pm.response.responseTime" => return Value::from(st.ctx.duration_ms),
        "pm.response.text()" => return Value::String(st.ctx.body.to_string()),
        _ => {}
    }
    if let Ok(i) = t.parse::<i64>() { return Value::from(i); }
    if let Ok(f) = t.parse::<f64>() { return Value::from(f); }
    if let Some(rest) = t.strip_prefix("pm.response.json()") { return st.parsed_json.as_ref().map(|j| traverse_path(j, rest)).unwrap_or(Value::Null); }
    if let Some(arg) = t.strip_prefix("pm.response.headers.get(").and_then(|s| s.strip_suffix(')')) {
        let name = unquote(arg).unwrap_or_else(|| arg.trim().to_string());
        return st.ctx.headers.iter().find(|h| h.key.eq_ignore_ascii_case(&name)).map(|h| Value::String(h.value.clone())).unwrap_or(Value::Null);
    }
    for prefix in ["pm.environment.get(", "pm.globals.get(", "pm.variables.get(", "pm.collectionVariables.get("] {
        if let Some(arg) = t.strip_prefix(prefix).and_then(|s| s.strip_suffix(')')) {
            let key = unquote(arg).unwrap_or_else(|| arg.trim().to_string());
            return vars.iter().find(|v| v.enabled && v.key.trim() == key.trim()).map(|v| Value::String(v.value.clone())).unwrap_or(Value::Null);
        }
    }
    let root_name = t.split(['.', '[']).next().unwrap_or("");
    if let Some(local) = st.locals.get(root_name) { return traverse_path(local, &t[root_name.len()..]); }
    Value::String(t.to_string())
}

fn eval_expect(stmt: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> Option<(AssertionKind, String, String, bool)> {
    if !stmt.starts_with("pm.expect(") { return None; }
    let close_idx = find_matching_delim(stmt, "pm.expect".len(), '(', ')')?;
    let lhs = eval_expr(&stmt["pm.expect(".len()..close_idx], st, vars);
    let chain = stmt[close_idx + 1..].trim().trim_end_matches(';').trim();
    let (negated, lhs_s) = (chain.contains(".not."), value_to_text(&lhs));
    if chain.ends_with(".ok") || chain.ends_with(".exist") {
        let ok = !matches!(&lhs, Value::Null | Value::Bool(false)) && !lhs_s.is_empty() && lhs_s != "0";
        return Some((AssertionKind::JsonFieldExists, "truthy".into(), lhs_s, if negated { !ok } else { ok }));
    }
    if chain.ends_with(".true") || chain.ends_with(".false") {
        let want = chain.ends_with(".true");
        return Some((AssertionKind::JsonFieldEquals, want.to_string(), lhs_s, if negated { lhs != Value::Bool(want) } else { lhs == Value::Bool(want) }));
    }
    for (op, kind) in [(".eql(", AssertionKind::JsonFieldEquals), (".equal(", AssertionKind::JsonFieldEquals), (".include(", AssertionKind::BodyContains), (".contain(", AssertionKind::BodyContains), (".above(", AssertionKind::DurationLt), (".below(", AssertionKind::DurationLt)] {
        if let Some(pos) = chain.find(op) {
            let rhs = eval_expr(chain[pos + op.len()..].trim().strip_suffix(')').unwrap_or(""), st, vars);
            let rhs_s = value_to_text(&rhs);
            let raw_ok = match op {
                ".eql(" | ".equal(" => lhs == rhs || lhs_s == rhs_s,
                ".include(" | ".contain(" => lhs_s.contains(&rhs_s),
                ".above(" => lhs_s.parse::<f64>().ok().zip(rhs_s.parse::<f64>().ok()).is_some_and(|(a, b)| a > b),
                ".below(" => lhs_s.parse::<f64>().ok().zip(rhs_s.parse::<f64>().ok()).is_some_and(|(a, b)| a < b),
                _ => false,
            };
            let fk = if negated && kind == AssertionKind::JsonFieldEquals { AssertionKind::JsonFieldNotEquals } else { kind };
            return Some((fk, rhs_s, lhs_s, if negated { !raw_ok } else { raw_ok }));
        }
    }
    None
}

fn eval_statements(block: &str, test_name: Option<&str>, st: &mut EvalState<'_>, vars: &mut Vec<EnvVariable>) {
    let mut checks = Vec::new();
    for line in split_top_level(block, ';') {
        for kw in ["const ", "let ", "var "] {
            if let Some((id, rhs)) = line.strip_prefix(kw).and_then(|r| r.split_once('=')) { let v = eval_expr(rhs, st, vars); st.locals.insert(id.trim().into(), v); break; }
        }
        for p in ["pm.environment.set(", "pm.globals.set(", "pm.collectionVariables.set("] {
            if let Some(inner) = line.strip_prefix(p).and_then(|s| s.strip_suffix(')')) {
                let args = split_top_level(inner, ',');
                if args.len() >= 2 {
                    let k = unquote(&args[0]).unwrap_or_else(|| value_to_text(&eval_expr(&args[0], st, vars)));
                    let v = value_to_text(&eval_expr(&args[1], st, vars));
                    if !k.trim().is_empty() { upsert_env_var(vars, &k, &v, false); }
                }
            }
        }
        for p in ["pm.environment.unset(", "pm.globals.unset(", "pm.collectionVariables.unset("] {
            if let Some(inner) = line.strip_prefix(p).and_then(|s| s.strip_suffix(')')) {
                let k = unquote(inner).unwrap_or_else(|| inner.trim().to_string());
                vars.retain(|v| v.key.trim() != k.trim());
            }
        }
        if let Some(arg) = line.strip_prefix("pm.response.to.have.status(").and_then(|s| s.strip_suffix(')')) {
            let ok = arg.trim().parse::<u16>().ok().is_some_and(|w| st.ctx.status == Some(w));
            checks.push((AssertionKind::StatusEquals, arg.trim().into(), st.ctx.status.map(|c| c.to_string()).unwrap_or_else(|| "none".into()), ok));
        } else if let Some(chk) = eval_expect(&line, st, vars) { checks.push(chk); }
    }
    if let Some(name) = test_name {
        let (kind, expected, actual, passed) = checks.iter().find(|c| !c.3).cloned().or_else(|| checks.last().cloned()).unwrap_or((AssertionKind::JsonFieldExists, "pass".into(), "ok".into(), true));
        let rule_id = format!("script-{}", st.assertions.len() + 1);
        st.assertions.push(AssertionResult { rule_id, kind, target: name.into(), expected, actual, passed });
    } else {
        for (kind, expected, actual, passed) in checks {
            let rule_id = format!("script-{}", st.assertions.len() + 1);
            st.assertions.push(AssertionResult { rule_id, kind, target: "script".into(), expected, actual, passed });
        }
    }
}

fn eval_script_inner(script: &str, ctx: &ScriptEvalContext<'_>, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome {
    if script.trim().is_empty() { return ScriptEvalOutcome::default(); }
    let clean = strip_comments(script);
    let mut st = EvalState { ctx, parsed_json: serde_json::from_str(ctx.body).ok(), locals: HashMap::new(), assertions: Vec::new() };
    let mut cursor = 0usize;
    while cursor < clean.len() {
        if let Some(rel) = clean[cursor..].find("pm.test(") {
            let start = cursor + rel;
            eval_statements(&clean[cursor..start], None, &mut st, vars);
            let Some(end) = find_matching_delim(&clean, start + "pm.test".len(), '(', ')') else { break; };
            let args = split_top_level(&clean[start + "pm.test(".len()..end], ',');
            let name = args.first().and_then(|a| unquote(a)).unwrap_or_else(|| "pm.test".into());
            if let Some(cb) = args.get(1) {
                if let Some((bo, bc)) = cb.find('{').and_then(|o| find_matching_delim(cb, o, '{', '}').map(|c| (o, c))) {
                    eval_statements(&cb[bo + 1..bc], Some(&name), &mut st, vars);
                }
            }
            cursor = end + 1;
        } else { eval_statements(&clean[cursor..], None, &mut st, vars); break; }
    }
    ScriptEvalOutcome { assertions: st.assertions }
}

pub fn eval_pre_script(script: &str, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome { eval_script_inner(script, &ScriptEvalContext::default(), vars) }
pub fn eval_post_script(script: &str, ctx: &ScriptEvalContext<'_>, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome { eval_script_inner(script, ctx, vars) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_env_mutations_and_pm_tests_in_headless_cli() {
        let mut vars = vec![EnvVariable { key: "obsolete".into(), value: "old".into(), secret: false, enabled: true }];
        eval_pre_script("// setup\npm.environment.set(\"traceId\", \"tr-99\");\npm.globals.set(\"region\", \"cn-sh\");\npm.environment.unset(\"obsolete\");", &mut vars);
        assert!(vars.iter().any(|v| v.key == "traceId" && v.value == "tr-99") && !vars.iter().any(|v| v.key == "obsolete"));
        let headers = vec![KeyValueItem { key: "X-Req-Id".into(), value: "req-42".into(), enabled: true }];
        let ctx = ScriptEvalContext { status: Some(200), body: r#"{"ok":true,"token":"tok_abc","user":{"role":"admin"},"items":[1,2]}"#, headers: &headers, duration_ms: 45 };
        let post = "const data = pm.response.json();\npm.environment.set(\"authToken\", data.token);\npm.test(\"Status is 200\", () => { pm.response.to.have.status(200); });\npm.test(\"Admin role\", () => { pm.expect(data.user.role).to.eql(\"admin\"); pm.expect(pm.response.text()).to.include(\"tok_abc\"); pm.expect(data.items.length).to.equal(2); pm.expect(pm.response.headers.get(\"X-Req-Id\")).to.equal(\"req-42\"); });\npm.test(\"Fail case\", () => { pm.expect(data.user.role).to.eql(\"guest\"); });";
        let out = eval_post_script(post, &ctx, &mut vars);
        assert!(vars.iter().any(|v| v.key == "authToken" && v.value == "tok_abc") && out.assertions.len() == 3);
        assert!(out.assertions[0].passed && out.assertions[1].passed && !out.assertions[2].passed);
        assert_eq!((out.assertions[2].actual.as_str(), out.assertions[2].expected.as_str()), ("admin", "guest"));
    }
}
