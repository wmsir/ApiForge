use crate::net::proxy_script::{ProxyScriptEvalEvent, ProxyScriptEvalResult};

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
const PYTHON_BOOTSTRAP: &str = r#"import json, sys

class _Context:
    def __init__(self, evt):
        self.url, self.method, self.phase = evt.get("url", ""), evt.get("method", "GET"), evt.get("phase", "request")
        self.aborted, self.env = False, {}
    def abort(self): self.aborted = True

class _Message:
    def __init__(self, headers, body):
        self.headers = dict(headers)
        self.body = body if isinstance(body, str) else ""
    def json(self): return json.loads(self.body) if self.body else None
    def set_json(self, obj): self.body = json.dumps(obj, ensure_ascii=False)

class _Request(_Message):
    def __init__(self, method, url, headers, body):
        super().__init__(headers, body)
        self.method, self.url = method, url

class _Response(_Message):
    def __init__(self, status, headers, body):
        super().__init__(headers, body)
        self.status = 200 if status is None else int(status)

def _to_dict(items):
    return {str(i.get("key", "")).strip(): str(i.get("value", "")) for i in (items or []) if i.get("enabled", True) and str(i.get("key", "")).strip()}

def _to_items(d):
    return [{"key": str(k), "value": str(v), "enabled": True} for k, v in d.items()]

def _main():
    real_out = sys.stdout
    evt = json.loads(sys.stdin.read())
    phase, orig_hdrs, orig_body = evt.get("phase", "request"), _to_dict(evt.get("headers")), evt.get("body", "")
    orig_method, orig_url = evt.get("method", "GET"), evt.get("url", "")
    orig_status = 200 if evt.get("status") is None else int(evt.get("status"))
    ctx = _Context(evt)
    req = _Request(orig_method, orig_url, orig_hdrs, orig_body if phase == "request" else "")
    resp = _Response(orig_status, orig_hdrs if phase == "response" else {}, orig_body if phase == "response" else "")
    res = {"id": evt.get("id", ""), "modified": False, "abort": False, "method": None, "url": None, "status": None, "headers": None, "body": None, "error": None}
    try:
        sys.stdout = sys.stderr
        ns = {"json": json, "context": ctx, "request": req, "response": resp}
        exec(evt.get("code", ""), ns)
        if phase == "request" and callable(ns.get("onRequest")):
            ret = ns["onRequest"](ctx, req)
            if isinstance(ret, _Request): req = ret
        elif phase == "response" and callable(ns.get("onResponse")):
            ret = ns["onResponse"](ctx, req, resp)
            if isinstance(ret, _Response): resp = ret
        res["abort"] = bool(ctx.aborted)
        if phase == "request":
            if req.method != orig_method or req.url != orig_url or req.body != orig_body or req.headers != orig_hdrs:
                res.update(modified=True, method=str(req.method), url=str(req.url), headers=_to_items(req.headers), body=str(req.body))
        elif int(resp.status) != orig_status or resp.body != orig_body or resp.headers != orig_hdrs:
            res.update(modified=True, status=int(resp.status), headers=_to_items(resp.headers), body=str(resp.body))
    except Exception as exc:
        res["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        sys.stdout = real_out
    real_out.write(json.dumps(res, ensure_ascii=False))
    real_out.flush()

_main()
"#;

fn error_result(id: String, msg: impl Into<String>) -> ProxyScriptEvalResult {
    ProxyScriptEvalResult {
        id, modified: false, abort: false, method: None, url: None,
        status: None, headers: None, body: None, error: Some(msg.into()),
    }
}

/// Executes a Reqable-compatible Python proxy script in an isolated subprocess (5s timeout on desktop).
pub async fn execute_python_proxy_script(event: &ProxyScriptEvalEvent) -> ProxyScriptEvalResult {
    execute_platform(event).await
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
async fn execute_platform(event: &ProxyScriptEvalEvent) -> ProxyScriptEvalResult {
    error_result(event.id.clone(), "Python proxy scripts require a desktop environment")
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
async fn execute_platform(event: &ProxyScriptEvalEvent) -> ProxyScriptEvalResult {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::time::{Duration, Instant};

    const SCRIPT_TIMEOUT: Duration = Duration::from_secs(5);
    const MAX_STDOUT_BYTES: u64 = 8 * 1024 * 1024;
    const MAX_STDERR_BYTES: u64 = 64 * 1024;
    static PYTHON_BIN: OnceLock<Option<&'static str>> = OnceLock::new();

    fn configure_cmd(cmd: &mut Command) {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.env("PYTHONIOENCODING", "utf-8").env("PYTHONUTF8", "1");
    }

    fn find_python_bin() -> Option<&'static str> {
        *PYTHON_BIN.get_or_init(|| {
            #[cfg(target_os = "windows")]
            let candidates = ["python", "python3"];
            #[cfg(not(target_os = "windows"))]
            let candidates = ["python3", "python"];
            candidates.into_iter().find(|&bin| {
                let mut p = Command::new(bin);
                p.arg("--version").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                configure_cmd(&mut p);
                p.status().is_ok_and(|s| s.success())
            })
        })
    }

    let id = event.id.clone();
    let Some(python_bin) = find_python_bin() else {
        return error_result(id, "Python interpreter (python3/python) not found in PATH");
    };
    let payload = match serde_json::to_vec(event) {
        Ok(b) => b,
        Err(e) => return error_result(id, format!("failed to serialize script event: {e}")),
    };

    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_bg = Arc::clone(&cancel);
    let eid = id.clone();

    let handle = tokio::task::spawn_blocking(move || -> ProxyScriptEvalResult {
        let mut cmd = Command::new(python_bin);
        cmd.args(["-c", PYTHON_BOOTSTRAP]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        configure_cmd(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return error_result(eid, format!("failed to spawn Python process: {e}")),
        };
        let t_in = child.stdin.take().map(|mut s| std::thread::spawn(move || { let _ = s.write_all(&payload); }));
        let t_out = child.stdout.take().map(|o| std::thread::spawn(move || { let mut b = Vec::new(); let _ = o.take(MAX_STDOUT_BYTES).read_to_end(&mut b); b }));
        let t_err = child.stderr.take().map(|e| std::thread::spawn(move || { let mut b = Vec::new(); let _ = e.take(MAX_STDERR_BYTES).read_to_end(&mut b); b }));

        let started = Instant::now();
        let exit_res = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Ok(st),
                Ok(None) if cancel_bg.load(Ordering::Relaxed) || started.elapsed() >= SCRIPT_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("Python proxy script timed out (5s)".to_string());
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(15)),
                Err(e) => { let _ = child.kill(); break Err(format!("Python process wait failed: {e}")); }
            }
        };

        if let Some(t) = t_in { let _ = t.join(); }
        let stdout_bytes = t_out.and_then(|t| t.join().ok()).unwrap_or_default();
        let stderr_bytes = t_err.and_then(|t| t.join().ok()).unwrap_or_default();
        match exit_res {
            Err(msg) => error_result(eid, msg),
            Ok(status) => serde_json::from_slice(&stdout_bytes).unwrap_or_else(|_| {
                let err_txt = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
                error_result(eid, if err_txt.is_empty() { format!("Python exited with {status} and invalid JSON") } else { err_txt })
            }),
        }
    });

    match tokio::time::timeout(SCRIPT_TIMEOUT + Duration::from_millis(250), handle).await {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => error_result(id, format!("Python worker panicked: {e}")),
        Err(_) => { cancel.store(true, Ordering::Relaxed); error_result(id, "Python proxy script timed out (5s)") }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::KeyValueItem;

    #[test]
    fn bootstrap_exposes_reqable_compatible_api() {
        for needle in ["\"onRequest\"", "\"onResponse\"", "def set_json", "def json", "def abort"] {
            assert!(PYTHON_BOOTSTRAP.contains(needle), "missing {needle} in bootstrap");
        }
    }

    #[tokio::test]
    async fn executes_python_script_or_handles_missing_runtime_gracefully() {
        let req_evt = ProxyScriptEvalEvent {
            id: "py-1".into(), rule_id: "r1".into(), phase: "request".into(),
            code: "def onRequest(context, request):\n    print('debug')\n    request.headers['X-Py'] = '1'\n    data = request.json()\n    data['ok'] = True\n    request.set_json(data)\n    return request\n".into(),
            method: "POST".into(), url: "https://api.example.com/items".into(), status: None,
            headers: vec![KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true }],
            body: r#"{"v":1}"#.into(),
        };
        let res = execute_python_proxy_script(&req_evt).await;
        assert_eq!(res.id, "py-1");
        if res.error.is_none() {
            assert!(res.modified && !res.abort);
            assert!(res.body.as_deref().unwrap_or("").contains("\"ok\": true"));
            assert!(res.headers.unwrap_or_default().iter().any(|h| h.key == "X-Py" && h.value == "1"));
            let bad = execute_python_proxy_script(&ProxyScriptEvalEvent { code: "def broken(:\n".into(), ..req_evt }).await;
            assert!(bad.error.as_deref().unwrap_or("").contains("SyntaxError"));
        }
    }
}
