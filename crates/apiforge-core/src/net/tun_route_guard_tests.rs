use super::*;

#[test]
fn default_guard_starts_inactive_and_validates_port() {
    let guard = TunRouteGuard::default();
    let st = guard.status();
    assert!(!st.active);
    assert_eq!(st.listen_port, DEFAULT_TUN_LISTEN_PORT);
    assert!(!st.platform.is_empty());

    let err = guard
        .apply(TunRouteApplyRequest {
            listen_port: 0,
            include_processes: Vec::new(),
            dry_run: true,
        })
        .unwrap_err();
    assert_eq!(err.code(), "INVALID_INPUT");

    let rb = guard.rollback();
    assert!(!rb.active);
}

#[test]
fn dry_run_generates_command_preview_without_activating_routes() {
    let guard = TunRouteGuard::default();
    let st = guard
        .apply(TunRouteApplyRequest {
            listen_port: 19988,
            include_processes: vec!["curl".into(), "bad;rm -rf /".into()],
            dry_run: true,
        })
        .expect("dry run");

    assert!(!st.active);
    assert!(st.dry_run);
    assert_eq!(st.listen_port, 19988);
    assert!(!st.applied_commands.is_empty());
    assert!(!st.rollback_commands.is_empty());
    assert!(st.applied_commands.iter().any(|c| c.contains("19988")));
    assert!(st.output.contains("curl"));
    assert!(!st.output.contains("bad;"));
    assert!(!st.output.contains('/'));
}

#[test]
fn builds_accurate_apply_and_rollback_plans_for_all_platforms() {
    let (win_up, win_dn) = build_platform_route_plan("windows", 18899);
    assert_eq!(win_up.len(), 2);
    assert_eq!(win_dn.len(), 2);
    assert!(win_up[0].contains("netsh interface portproxy add v4tov4"));
    assert!(win_up[0].contains("connectport=18899"));
    assert!(win_dn[0].contains("netsh interface portproxy delete v4tov4"));

    let (mac_up, mac_dn) = build_platform_route_plan("macos", 18899);
    assert_eq!(mac_up.len(), 2);
    assert_eq!(mac_dn.len(), 1);
    assert!(mac_up[0].contains("pfctl -a com.apiforge.transparent -f -"));
    assert!(mac_up[0].contains("18899"));
    assert!(mac_dn[0].contains("-F all"));

    let (lin_up, lin_dn) = build_platform_route_plan("linux", 18899);
    assert_eq!(lin_up.len(), 3);
    assert_eq!(lin_dn.len(), 3);
    assert!(lin_up[1].contains("iptables -t nat -A OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports 18899"));
    assert!(lin_dn[0].contains("iptables -t nat -D OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports 18899"));

    let (ohos_up, ohos_dn) = build_platform_route_plan("harmonyos", 18899);
    assert_eq!(ohos_up.len(), 1);
    assert_eq!(ohos_dn.len(), 1);
    assert!(ohos_up[0].contains("18899"));
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[test]
fn desktop_mock_runner_covers_apply_partial_failure_rollback_and_drop() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    // 1) Successful apply followed by explicit rollback
    let guard = TunRouteGuard::default();
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);
    let applied = guard
        .apply_with_runner(
            TunRouteApplyRequest {
                listen_port: 18899,
                include_processes: vec!["node".into()],
                dry_run: false,
            },
            move |step| {
                calls_ref.fetch_add(1, Ordering::SeqCst);
                Ok(format!("ok: {}", step.program))
            },
        )
        .expect("apply ok");
    assert!(applied.active);
    assert!(!applied.dry_run);
    assert!(calls.load(Ordering::SeqCst) >= 2);
    assert!(applied.warning.is_some());

    let rb_calls = Arc::new(AtomicUsize::new(0));
    let rb_ref = Arc::clone(&rb_calls);
    let rolled = guard.rollback_with_runner(move |step| {
        rb_ref.fetch_add(1, Ordering::SeqCst);
        Ok(format!("undo: {}", step.program))
    });
    assert!(!rolled.active);
    assert!(rb_calls.load(Ordering::SeqCst) >= 1);

    // 2) Partial failure triggers automatic rollback and reports warning
    let fail_guard = TunRouteGuard::default();
    let step_idx = Arc::new(AtomicUsize::new(0));
    let step_ref = Arc::clone(&step_idx);
    let partial = fail_guard
        .apply_with_runner(
            TunRouteApplyRequest {
                listen_port: 18899,
                include_processes: Vec::new(),
                dry_run: false,
            },
            move |_| {
                let n = step_ref.fetch_add(1, Ordering::SeqCst);
                if n == 1 {
                    Err("permission denied".into())
                } else {
                    Ok("ok".into())
                }
            },
        )
        .expect("partial fail status");
    assert!(!partial.active);
    assert!(partial.warning.as_deref().is_some_and(|w| w.contains("permission denied")));
    // Verify rollback ran after the 2nd step failed (calls > 2)
    assert!(step_idx.load(Ordering::SeqCst) > 2);

    // 3) Drop safely triggers rollback when active (with empty specs so no OS command executes)
    {
        let drop_guard = TunRouteGuard::default();
        {
            if let Ok(mut st) = drop_guard.state.lock() {
                st.active = true;
                st.dry_run = false;
                st.rollback_specs.clear();
            }
        }
        drop(drop_guard);
    }
}

#[test]
fn serializes_tun_route_models_using_camel_case() {
    let req = TunRouteApplyRequest {
        listen_port: 18899,
        include_processes: vec!["chrome".into()],
        dry_run: true,
    };
    let req_json = serde_json::to_string(&req).expect("serialize req");
    assert!(req_json.contains("\"listenPort\":18899"));
    assert!(req_json.contains("\"includeProcesses\":[\"chrome\"]"));
    assert!(req_json.contains("\"dryRun\":true"));

    let st = TunRouteGuard::default().status();
    let st_json = serde_json::to_string(&st).expect("serialize status");
    assert!(st_json.contains("\"listenPort\":18899"));
    assert!(st_json.contains("\"appliedCommands\":[]"));
    assert!(st_json.contains("\"rollbackCommands\":[]"));
}
