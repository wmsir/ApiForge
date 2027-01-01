#[path = "cli_script_lex.rs"]
mod lex;
#[path = "cli_script_stdlib.rs"]
mod stdlib;

use std::collections::HashMap;
use std::time::Duration;

use apiforge_core::models::{AssertionKind, AssertionResult, EnvVariable, KeyValueItem};
use apiforge_core::net::http_client::shared_client;
use apiforge_core::net::redact::now_ms;
use apiforge_core::net::runner::upsert_env_var;
use lex::{find_matching_delim, is_truthy, next_stmt_end, split_top_level, strip_comments, traverse_path, unquote, value_to_f64, value_to_text};
use serde_json::Value;

const MAX_FOR_ITERS: usize = 100;
const SEND_REQ_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Default)]
pub struct ScriptEvalContext<'a> { pub status: Option<u16>, pub body: &'a str, pub headers: &'a [KeyValueItem], pub duration_ms: u64 }

#[derive(Debug, Default)]
pub struct ScriptEvalOutcome { pub assertions: Vec<AssertionResult>, pub next_request: Option<Option<String>> }

struct PendingSendReq { url: String, cb_body: Option<String> }

struct EvalState<'a> {
    ctx: &'a ScriptEvalContext<'a>, parsed_json: Option<Value>, locals: HashMap<String, Value>,
    assertions: Vec<AssertionResult>, next_request: Option<Option<String>>, pending_sends: Vec<PendingSendReq>,
}

fn eval_expr(expr: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> Value {
    let t = expr.trim().trim_end_matches(';').trim();
    if let Some(s) = unquote(t) { return Value::String(s); }
    let plus_parts = split_top_level(t, '+');
    if plus_parts.len() > 1 {
        let vals: Vec<Value> = plus_parts.iter().map(|p| eval_expr(p, st, vars)).collect();
        if vals.iter().all(|v| matches!(v, Value::Number(_))) {
            let sum: f64 = vals.iter().filter_map(Value::as_f64).sum();
            return if sum.fract() == 0.0 { Value::from(sum as i64) } else { Value::from(sum) };
        }
        return Value::String(vals.iter().map(value_to_text).collect::<Vec<_>>().join(""));
    }
    match t {
        "true" => return Value::Bool(true), "false" => return Value::Bool(false),
        "null" | "undefined" => return Value::Null, "Date.now()" => return Value::from(now_ms()),
        "pm.response.code" | "pm.response.status" | "res.code" | "res.status" => return st.ctx.status.map(Value::from).unwrap_or(Value::Null),
        "pm.response.responseTime" => return Value::from(st.ctx.duration_ms),
        "pm.response.text()" | "res.text()" => return Value::String(st.ctx.body.to_string()),
        _ => {}
    }
    if let Ok(i) = t.parse::<i64>() { return Value::from(i); }
    if let Ok(f) = t.parse::<f64>() { return Value::from(f); }
    for jp in ["pm.response.json()", "res.json()"] {
        if let Some(rest) = t.strip_prefix(jp) { return st.parsed_json.as_ref().map(|j| traverse_path(j, rest)).unwrap_or(Value::Null); }
    }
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
    if let Some(local) = st.locals.get(root_name).filter(|_| !t.ends_with(')')) {
        return traverse_path(local, &t[root_name.len()..]);
    }
    if let Some(v) = stdlib::try_eval_stdlib(t, &|sub| eval_expr(sub, st, vars)) {
        return v;
    }
    Value::String(t.to_string())
}

fn eval_cond_atom(expr: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> bool {
    let t = expr.trim();
    if t.is_empty() { return false; }
    if t.starts_with('(') && find_matching_delim(t, 0, '(', ')') == Some(t.len() - 1) { return eval_cond(&t[1..t.len() - 1], st, vars); }
    if let Some(rest) = t.strip_prefix('!') { return !eval_cond_atom(rest, st, vars); }
    for op in ["===", "!==", "==", "!=", ">=", "<=", ">", "<"] {
        if let Some((lhs, rhs)) = t.split_once(op) {
            let (lv, rv) = (eval_expr(lhs, st, vars), eval_expr(rhs, st, vars));
            let (ls, rs) = (value_to_text(&lv), value_to_text(&rv));
            let pair = value_to_f64(&lv).zip(value_to_f64(&rv));
            let eq = lv == rv || ls == rs || pair.is_some_and(|(a, b)| a.total_cmp(&b).is_eq());
            return match op { "===" | "==" => eq, "!==" | "!=" => !eq, ">=" => pair.is_some_and(|(a, b)| a >= b), "<=" => pair.is_some_and(|(a, b)| a <= b), ">" => pair.is_some_and(|(a, b)| a > b), "<" => pair.is_some_and(|(a, b)| a < b), _ => false };
        }
    }
    is_truthy(&eval_expr(t, st, vars))
}

fn eval_cond(expr: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> bool {
    expr.split("||").any(|or_p| or_p.split("&&").all(|and_p| eval_cond_atom(and_p, st, vars)))
}

fn eval_expect(stmt: &str, st: &EvalState<'_>, vars: &[EnvVariable]) -> Option<(AssertionKind, String, String, bool)> {
    if !stmt.starts_with("pm.expect(") { return None; }
    let close_idx = find_matching_delim(stmt, "pm.expect".len(), '(', ')')?;
    let lhs = eval_expr(&stmt["pm.expect(".len()..close_idx], st, vars);
    let chain = stmt[close_idx + 1..].trim().trim_end_matches(';').trim();
    let (negated, lhs_s) = (chain.contains(".not."), value_to_text(&lhs));
    if chain.ends_with(".ok") || chain.ends_with(".exist") {
        let ok = is_truthy(&lhs);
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

fn eval_step_expr(step: &str, st: &mut EvalState<'_>, vars: &[EnvVariable]) {
    let t = step.trim();
    if let Some(id) = t.strip_suffix("++").map(str::trim) {
        let cur = st.locals.get(id).and_then(Value::as_i64).unwrap_or(0);
        st.locals.insert(id.into(), Value::from(cur + 1));
    } else if let Some(id) = t.strip_suffix("--").map(str::trim) {
        let cur = st.locals.get(id).and_then(Value::as_i64).unwrap_or(0);
        st.locals.insert(id.into(), Value::from(cur - 1));
    } else if let Some((id, rhs)) = t.split_once("+=") {
        let cur = st.locals.get(id.trim()).and_then(Value::as_i64).unwrap_or(0);
        st.locals.insert(id.trim().into(), Value::from(cur + eval_expr(rhs, st, vars).as_i64().unwrap_or(1)));
    } else if let Some((id, rhs)) = t.split_once('=') {
        let v = eval_expr(rhs, st, vars);
        st.locals.insert(id.trim().into(), v);
    }
}

fn eval_single_stmt(line: &str, st: &mut EvalState<'_>, vars: &mut Vec<EnvVariable>, checks: &mut Vec<(AssertionKind, String, String, bool)>) {
    let line = line.trim();
    if line.is_empty() { return; }
    for kw in ["const ", "let ", "var "] {
        if let Some((id, rhs)) = line.strip_prefix(kw).and_then(|r| r.split_once('=')) { let v = eval_expr(rhs, st, vars); st.locals.insert(id.trim().into(), v); return; }
    }
    for p in ["pm.execution.setNextRequest(", "postman.setNextRequest("] {
        if let Some(inner) = line.strip_prefix(p).and_then(|s| s.strip_suffix(')')) {
            let v = eval_expr(inner, st, vars);
            st.next_request = Some(if v.is_null() { None } else { Some(value_to_text(&v)) });
            return;
        }
    }
    if let Some(inner) = line.strip_prefix("pm.sendRequest(").and_then(|s| s.strip_suffix(')')) {
        let args = split_top_level(inner, ',');
        if let Some(first) = args.first() {
            let url = unquote(first).unwrap_or_else(|| value_to_text(&eval_expr(first, st, vars)));
            let cb_body = args.get(1).and_then(|cb| cb.find('{').and_then(|o| find_matching_delim(cb, o, '{', '}').map(|c| cb[o + 1..c].to_string())));
            if !url.trim().is_empty() { st.pending_sends.push(PendingSendReq { url, cb_body }); }
        }
        return;
    }
    for p in ["pm.environment.set(", "pm.globals.set(", "pm.collectionVariables.set("] {
        if let Some(inner) = line.strip_prefix(p).and_then(|s| s.strip_suffix(')')) {
            let args = split_top_level(inner, ',');
            if args.len() >= 2 {
                let k = unquote(&args[0]).unwrap_or_else(|| value_to_text(&eval_expr(&args[0], st, vars)));
                let v = value_to_text(&eval_expr(&args[1], st, vars));
                if !k.trim().is_empty() { upsert_env_var(vars, &k, &v, false); }
            }
            return;
        }
    }
    for p in ["pm.environment.unset(", "pm.globals.unset(", "pm.collectionVariables.unset("] {
        if let Some(inner) = line.strip_prefix(p).and_then(|s| s.strip_suffix(')')) {
            let k = unquote(inner).unwrap_or_else(|| inner.trim().to_string());
            vars.retain(|v| v.key.trim() != k.trim());
            return;
        }
    }
    if let Some(arg) = line.strip_prefix("pm.response.to.have.status(").and_then(|s| s.strip_suffix(')')) {
        let ok = arg.trim().parse::<u16>().ok().is_some_and(|w| st.ctx.status == Some(w));
        checks.push((AssertionKind::StatusEquals, arg.trim().into(), st.ctx.status.map(|c| c.to_string()).unwrap_or_else(|| "none".into()), ok));
    } else if let Some(chk) = eval_expect(line, st, vars) { checks.push(chk); }
    else if line.ends_with("++") || line.ends_with("--") || line.contains("+=") { eval_step_expr(line, st, vars); }
}

fn eval_block(src: &str, test_name: Option<&str>, st: &mut EvalState<'_>, vars: &mut Vec<EnvVariable>) {
    let (mut cur, mut checks) = (0usize, Vec::new());
    while cur < src.len() {
        while cur < src.len() && matches!(src.as_bytes()[cur], b' ' | b'\t' | b'\r' | b'\n' | b';') { cur += 1; }
        if cur >= src.len() { break; }
        let rem = &src[cur..];
        if rem.starts_with("pm.test(") {
            let Some(end) = find_matching_delim(src, cur + "pm.test".len(), '(', ')') else { break; };
            let args = split_top_level(&src[cur + "pm.test(".len()..end], ',');
            let name = args.first().and_then(|a| unquote(a)).unwrap_or_else(|| "pm.test".into());
            if let Some(cb) = args.get(1) {
                if let Some((bo, bc)) = cb.find('{').and_then(|o| find_matching_delim(cb, o, '{', '}').map(|c| (o, c))) { eval_block(&cb[bo + 1..bc], Some(&name), st, vars); }
            }
            cur = end + 1;
        } else if rem.starts_with("if") && rem.as_bytes().get(2).is_some_and(|b| *b == b'(' || b.is_ascii_whitespace()) {
            let Some(po) = rem.find('(').map(|o| cur + o) else { break; };
            let Some(pc) = find_matching_delim(src, po, '(', ')') else { break; };
            let Some(bo) = src[pc + 1..].find('{').map(|o| pc + 1 + o) else { break; };
            let Some(bc) = find_matching_delim(src, bo, '{', '}') else { break; };
            let cond_ok = eval_cond(&src[po + 1..pc], st, vars);
            let mut next_cur = bc + 1;
            let mut else_block: Option<&str> = None;
            if let Some(rest) = src[next_cur..].trim_start().strip_prefix("else") {
                let (off_after_else, trimmed_rest) = (src.len() - rest.len(), rest.trim_start());
                if trimmed_rest.starts_with('{') {
                    let eo = src.len() - trimmed_rest.len();
                    if let Some(ec) = find_matching_delim(src, eo, '{', '}') { else_block = Some(&src[eo + 1..ec]); next_cur = ec + 1; }
                } else if trimmed_rest.starts_with("if") {
                    let eo = src.len() - trimmed_rest.len();
                    if let Some(ep) = src[eo..].find('{').map(|o| eo + o).and_then(|o| find_matching_delim(src, o, '{', '}')) { else_block = Some(&src[off_after_else..=ep]); next_cur = ep + 1; }
                }
            }
            if cond_ok { eval_block(&src[bo + 1..bc], None, st, vars); } else if let Some(eb) = else_block { eval_block(eb, None, st, vars); }
            cur = next_cur;
        } else if rem.starts_with("for") && rem.as_bytes().get(3).is_some_and(|b| *b == b'(' || b.is_ascii_whitespace()) {
            let Some(po) = rem.find('(').map(|o| cur + o) else { break; };
            let Some(pc) = find_matching_delim(src, po, '(', ')') else { break; };
            let Some(bo) = src[pc + 1..].find('{').map(|o| pc + 1 + o) else { break; };
            let Some(bc) = find_matching_delim(src, bo, '{', '}') else { break; };
            let parts = split_top_level(&src[po + 1..pc], ';');
            if parts.len() == 3 {
                let mut dummy = Vec::new();
                eval_single_stmt(&parts[0], st, vars, &mut dummy);
                for _ in 0..MAX_FOR_ITERS {
                    if !eval_cond(&parts[1], st, vars) { break; }
                    eval_block(&src[bo + 1..bc], None, st, vars);
                    eval_step_expr(&parts[2], st, vars);
                }
            }
            cur = bc + 1;
        } else {
            let end = next_stmt_end(src, cur);
            eval_single_stmt(&src[cur..end], st, vars, &mut checks);
            cur = (end + 1).min(src.len());
        }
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

fn needs_es_engine(src: &str) -> bool {
    !src.contains("sendRequest")
        && (src.contains("function ") || src.contains("class ") || src.contains("try {")
            || src.contains("switch (") || src.contains(".map(") || src.contains(".filter(")
            || src.contains(".reduce(") || src.contains("new RegExp"))
}

fn eval_script_inner(script: &str, ctx: &ScriptEvalContext<'_>, vars: &mut Vec<EnvVariable>) -> (ScriptEvalOutcome, Vec<PendingSendReq>) {
    if script.trim().is_empty() { return (ScriptEvalOutcome::default(), Vec::new()); }
    if needs_es_engine(script) {
        let env_map: HashMap<String, String> = vars.iter().filter(|v| v.enabled).map(|v| (v.key.clone(), v.value.clone())).collect();
        let hdr_json = serde_json::to_string(ctx.headers).unwrap_or_else(|_| "[]".into());
        let es = crate::cli_js_engine::run_cli_es_script(script, ctx.status.unwrap_or(0), ctx.body, &hdr_json, &env_map);
        for (k, v) in es.env_updates { upsert_env_var(vars, &k, &v, false); }
        let assertions = es.tests.into_iter().enumerate().map(|(i, (name, passed, err))| AssertionResult {
            rule_id: format!("es-script-{}", i + 1), kind: AssertionKind::JsonFieldExists,
            target: name, expected: "pass".into(), actual: err.unwrap_or_else(|| "ok".into()), passed,
        }).collect();
        let next_request = es.next_request.map(|n| if n.is_empty() { None } else { Some(n) });
        return (ScriptEvalOutcome { assertions, next_request }, Vec::new());
    }
    let clean = strip_comments(script);
    let mut st = EvalState { ctx, parsed_json: serde_json::from_str(ctx.body).ok(), locals: HashMap::new(), assertions: Vec::new(), next_request: None, pending_sends: Vec::new() };
    eval_block(&clean, None, &mut st, vars);
    (ScriptEvalOutcome { assertions: st.assertions, next_request: st.next_request }, st.pending_sends)
}

pub fn eval_pre_script(script: &str, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome { eval_script_inner(script, &ScriptEvalContext::default(), vars).0 }
#[cfg_attr(not(test), allow(dead_code))]
pub fn eval_post_script(script: &str, ctx: &ScriptEvalContext<'_>, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome { eval_script_inner(script, ctx, vars).0 }

pub async fn eval_post_script_async(script: &str, ctx: &ScriptEvalContext<'_>, vars: &mut Vec<EnvVariable>) -> ScriptEvalOutcome {
    let (mut outcome, sends) = eval_script_inner(script, ctx, vars);
    if sends.is_empty() { return outcome; }
    let Ok(client) = shared_client(false) else { return outcome; };
    for req in sends {
        if let Ok(resp) = client.get(req.url.trim()).timeout(SEND_REQ_TIMEOUT).send().await {
            let (status, body) = (resp.status().as_u16(), resp.text().await.unwrap_or_default());
            if let Some(cb) = req.cb_body {
                let sub_ctx = ScriptEvalContext { status: Some(status), body: &body, headers: &[], duration_ms: 0 };
                let (sub_out, _) = eval_script_inner(&cb, &sub_ctx, vars);
                outcome.assertions.extend(sub_out.assertions);
                if sub_out.next_request.is_some() { outcome.next_request = sub_out.next_request; }
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn evaluates_if_else_bounded_for_loops_and_set_next_request() {
        let mut vars = Vec::new();
        let headers = vec![KeyValueItem { key: "X-Req-Id".into(), value: "req-42".into(), enabled: true }];
        let ctx = ScriptEvalContext { status: Some(200), body: r#"{"ok":true,"token":"tok_abc"}"#, headers: &headers, duration_ms: 30 };
        let post = "const data = pm.response.json();\nif (pm.response.code === 200) { pm.environment.set(\"branch\", \"ok\"); pm.execution.setNextRequest(\"Step C\"); } else { pm.environment.set(\"branch\", \"err\"); }\nfor (let i = 0; i < 150; i++) { pm.environment.set(\"loopLast\", i); }\npm.test(\"Branch OK\", () => { pm.expect(pm.environment.get(\"branch\")).to.eql(\"ok\"); });";
        let out = eval_post_script(post, &ctx, &mut vars);
        assert_eq!(out.next_request, Some(Some("Step C".into())));
        assert!(vars.iter().any(|v| v.key == "loopLast" && v.value == "99"));
        assert!(out.assertions.len() == 1 && out.assertions[0].passed);
        assert_eq!(eval_post_script("postman.setNextRequest(null);", &ctx, &mut vars).next_request, Some(None));
    }

    #[tokio::test]
    async fn executes_pm_send_request_in_async_post_script() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        let h = tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let mut buf = [0u8; 512]; let _ = s.read(&mut buf).await;
            let body = r#"{"pong":"yes"}"#;
            s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.expect("write");
        });
        let (mut vars, ctx) = (Vec::new(), ScriptEvalContext { status: Some(200), body: "{}", headers: &[], duration_ms: 10 });
        let script = format!("pm.sendRequest(\"http://127.0.0.1:{port}/ping\", (err, res) => {{ pm.environment.set(\"subCode\", res.code); pm.environment.set(\"subPong\", res.json().pong); }});");
        let _ = eval_post_script_async(&script, &ctx, &mut vars).await;
        h.await.expect("srv");
        assert!(vars.iter().any(|v| v.key == "subCode" && v.value == "200") && vars.iter().any(|v| v.key == "subPong" && v.value == "yes"));
    }
}
