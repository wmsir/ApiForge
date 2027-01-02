pub mod commands;
pub mod tray;
pub use apiforge_core::{
    error, license, mcp, models, models_ext, models_mcp, models_proxy, net, settings, state,
    workspace,
};

use tauri::Manager;

fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
    tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::LogDir { file_name: None }),
            Target::new(TargetKind::Stdout),
        ])
        .level(log::LevelFilter::Info)
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepOne)
        .build()
}

pub(crate) fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(all(
        not(any(target_os = "android", target_os = "ios")),
        feature = "direct-updater"
    ))]
    {
        let updater_plugin = tauri_plugin_updater::Builder::new()
            .header("X-FWPT-Client-App", "apiforge")
            .and_then(|b| b.header("X-FWPT-Client-Version", env!("CARGO_PKG_VERSION")))
            .and_then(|b| b.header("X-FWPT-Client-Platform", std::env::consts::OS))
            .and_then(|b| b.header("X-FWPT-Client-Arch", std::env::consts::ARCH))
            .and_then(|b| b.header("X-FWPT-Client-Intent", "self-update"))
            .unwrap_or_else(|_| tauri_plugin_updater::Builder::new())
            .build();
        builder = builder
            .plugin(updater_plugin)
            .plugin(tauri_plugin_process::init());
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }));
    }

    let app = builder
        .plugin(log_plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(all(
                not(any(target_os = "android", target_os = "ios")),
                feature = "direct-updater"
            ))]
            let _ = app.add_capability(
                tauri::ipc::CapabilityBuilder::new("direct-updater")
                    .window("main")
                    .permission("updater:default")
                    .permission("process:default"),
            );

            let config_dir = app.path().app_config_dir().ok();
            let data_dir = app.path().app_data_dir().ok();
            let app_state = state::AppState::new_with_data_dir(config_dir, data_dir);
            app.manage(app_state);
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let Err(err) = tray::setup_tray(app) {
                log::warn!("system tray initialization skipped: {err}");
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    if let Some(win) = handle.get_webview_window("main") {
                        if !win.is_visible().unwrap_or(true) {
                            let _ = win.show();
                        }
                    }
                });
            }
            log::info!(
                "ApiForge {} started (dev license key build: {})",
                app.package_info().version,
                license::key::uses_dev_key()
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::get_app_info,
            commands::app::get_runtime_info,
            commands::app::get_initial_locale,
            commands::app::get_license_status,
            commands::app::activate_license,
            commands::app::deactivate_license,
            commands::app::get_settings,
            commands::app::save_settings,
            commands::workspace::init_workspace,
            commands::workspace::list_collections,
            commands::workspace::save_collection,
            commands::workspace::trash_collection,
            commands::workspace::load_environments,
            commands::workspace::save_environments,
            commands::workspace::parse_curl_command,
            commands::workspace::export_curl_command,
            commands::workspace::import_spec_collection,
            commands::workspace::export_collection_spec,
            commands::workspace::save_exported_spec,
            commands::workspace::list_history,
            commands::workspace::clear_history,
            commands::http::send_http_request,
            commands::http::cancel_http_request,
            commands::http::fetch_oauth2_token,
            commands::http::run_collection,
            commands::http::cancel_collection_run,
            commands::cookies::list_cookies,
            commands::cookies::upsert_cookie,
            commands::cookies::delete_cookie,
            commands::cookies::clear_cookies,
            commands::stream::ws_connect,
            commands::stream::ws_send,
            commands::stream::ws_disconnect,
            commands::stream::sse_connect,
            commands::stream::sse_disconnect,
            commands::pro_tools::proxy_start,
            commands::pro_tools::proxy_start_ex,
            commands::pro_tools::proxy_stop,
            commands::pro_tools::proxy_status,
            commands::pro_tools::proxy_list_entries,
            commands::pro_tools::proxy_clear_entries,
            commands::pro_tools::proxy_get_rules,
            commands::pro_tools::proxy_save_rules,
            commands::pro_tools::proxy_get_ca_info,
            commands::pro_tools::proxy_regenerate_ca,
            commands::pro_tools::proxy_install_ca,
            commands::pro_tools::proxy_resolve_script,
            commands::pro_tools::proxy_toggle_system_proxy,
            commands::pro_tools::proxy_list_breakpoints,
            commands::pro_tools::proxy_resolve_breakpoint,
            commands::pro_tools::proxy_reverse_statuses,
            commands::pro_tools::proxy_sync_reverse_proxies,
            commands::protocols::grpc_parse_proto,
            commands::protocols::grpc_invoke_unary,
            commands::protocols::socket_connect,
            commands::protocols::socket_send,
            commands::protocols::socket_disconnect,
            commands::protocols::oauth2_pkce_start,
            commands::protocols::oauth2_pkce_complete,
            commands::protocols::db_execute_query,
            commands::protocols::grpc_reflect_services,
            commands::protocols::grpc_invoke_stream,
            commands::protocols::list_workspace_assets,
            commands::protocols::save_workspace_asset,
            commands::protocols::delete_workspace_asset,
            commands::protocols::list_client_certs,
            commands::protocols::save_client_certs,
            commands::protocols::grpc_stream_open,
            commands::protocols::grpc_stream_send,
            commands::protocols::grpc_stream_half_close,
            commands::protocols::grpc_stream_close,
            commands::protocols::mqtt_execute_action,
            commands::protocols::refresh_oauth2_token,
            commands::protocols::git_workspace_status,
            commands::protocols::git_workspace_diff,
            commands::protocols::git_workspace_commit,
            commands::protocols::git_workspace_sync,
            commands::v030::kafka_execute_action,
            commands::v030::dubbo_invoke,
            commands::v030::socketio_connect,
            commands::v030::socketio_emit,
            commands::v030::socketio_disconnect,
            commands::v030::send_monitor_email_alert,
            commands::v030::git_workspace_branches,
            commands::v030::git_workspace_checkout,
            commands::v030::git_workspace_merge,
            commands::v030::git_workspace_resolve,
            commands::v030::run_proxied_command,
            commands::v030::lan_share_start,
            commands::v030::lan_share_stop,
            commands::v030::lan_share_status,
            commands::v040::http3_probe_endpoint,
            commands::v040::transparent_proxy_start,
            commands::v040::transparent_proxy_stop,
            commands::v040::transparent_proxy_status,
            commands::v040::proxy_ssl_pinning_guide,
            commands::v040::monitor_daemon_preview,
            commands::v040::monitor_daemon_install,
            commands::v040::team_hub_start,
            commands::v040::team_hub_stop,
            commands::v040::team_hub_status,
            commands::v040::team_hub_issue_token,
            commands::v040::team_hub_revoke_token,
            commands::v040::team_hub_pull,
            commands::v040::team_hub_push,
            commands::v040::team_hub_fetch_comments,
            commands::v040::team_hub_post_comment,
            commands::v050::launch_isolated_proxy_browser,
            commands::v050::team_hub_fetch_history,
            commands::v050::team_hub_merge_collection,
            commands::v050::amqp_execute,
            commands::v050::stomp_execute,
            commands::v050::ssh_tunnel_start,
            commands::v050::ssh_tunnel_stop,
            commands::v050::ssh_tunnel_list,
            commands::v050::graphql_sub_open,
            commands::v050::graphql_sub_poll,
            commands::v050::graphql_sub_close,
            commands::v050::capture_import_session,
            commands::v050::http3_send_request,
            commands::v050::ai_assist_run,
            commands::v050::mock_save_expectations,
            commands::v050::proxy_set_socks_auth,
            commands::v060::wsdl_parse_collection,
            commands::v060::thrift_invoke,
            commands::v060::openwire_execute,
            commands::v060::device_qa_action,
            commands::v060::proxy_process_icons,
            commands::v060::db_introspect_schema,
            commands::v060::kafka_schema_registry_fetch,
            commands::v060::team_hub_list_audit,
            commands::v060::team_hub_list_proposals,
            commands::v060::team_hub_submit_proposal,
            commands::v060::team_hub_approve_proposal,
            commands::v060::team_hub_set_access_policy,
            commands::v060::team_hub_register_user,
            commands::v060::team_hub_login_user,
            commands::v060::team_hub_sync_encrypted_env,
            commands::v060::ext_program_run,
            commands::v060::plugin_fetch_catalog,
            commands::v060::capture_import_binary,
            commands::pro_tools::mock_start,
            commands::pro_tools::mock_stop,
            commands::pro_tools::mock_status,
            commands::pro_tools::mock_update_rules,
            commands::pro_tools::mock_generate_from_collection,
            commands::pro_tools::run_benchmark,
            commands::pro_tools::cancel_benchmark,
            commands::mcp::mcp_server_status,
            commands::mcp::mcp_server_start,
            commands::mcp::mcp_server_stop,
            commands::mcp::mcp_server_rotate_token,
            commands::mcp::mcp_server_update_config,
            commands::mcp::mcp_server_list_audit,
            commands::mcp::mcp_server_clear_audit,
            commands::mcp::mcp_client_connect,
            commands::mcp::mcp_client_disconnect,
            commands::mcp::mcp_client_call_tool,
            commands::mcp::mcp_client_read_resource,
            commands::mcp::mcp_client_get_prompt,
            commands::v070::probe_quic_handshake,
            commands::v070::detect_tun_capabilities,
            commands::v070::list_local_lan_ips,
            commands::v070::provision_simulator_cert,
            commands::v070::execute_proxy_compose,
            commands::v070::execute_proxy_repeat_advanced,
            commands::v070::sync_remote_spec,
            commands::v070::execute_sqlite_mutation,
            commands::v070::export_db_result,
            commands::v070::execute_kafka_tail,
            commands::v070::execute_mongo_aggregate,
            commands::v070::start_interactive_docs,
            commands::v070::stop_interactive_docs,
            commands::v070::get_interactive_docs_status,
            commands::v070::export_git_text_workspace,
            commands::v070::import_git_text_workspace,
            commands::v070::run_ai_context_action,
            commands::v070::generate_mocks_from_schema,
            commands::v080::execute_real_http3_request,
            commands::v080::execute_sqlite_native,
            commands::v080::execute_oracle_native_sql,
            commands::v080::import_browser_cookies,
            commands::v080::start_lan_companion,
            commands::v080::stop_lan_companion,
            commands::v080::get_lan_companion_status,
            commands::v080::sync_lan_companion_workspace,
            commands::v080::drain_lan_companion_traffic,
            commands::v080::export_browser_extension_bundle,
            commands::v080::listen_oauth2_callback_once,
            commands::v080::tray_set_system_proxy_state,
            commands::v080::tray_get_status,
            commands::v080::cli_eval_es_script_preview,
            commands::v090::list_dns_host_rules,
            commands::v090::save_dns_host_rules,
            commands::v090::resolve_dns_host_preview,
            commands::v090::decode_captured_grpc_body,
            commands::v090::sync_cookies_from_proxy_traffic,
            commands::v090::apply_tun_routes,
            commands::v090::rollback_tun_routes,
            commands::v090::get_tun_route_status,
            commands::v100::proxy_get_map_rules,
            commands::v100::proxy_save_map_rules,
            commands::v100::proxy_test_map_rule,
            commands::v100::inspect_tls_certificate,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ApiForge application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = &event {
            handle.state::<state::AppState>().shutdown_all();
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = &event {
            focus_main_window(handle);
        }
    });
}
