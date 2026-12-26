use super::*;
use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, MockRule};
use crate::net::http_client::shared_client;
use crate::net::team_hub::{team_hub_pull, TeamHubService, TeamHubSyncRequest};

fn sample_req(id: &str, name: &str) -> HttpRequestSpec {
    HttpRequestSpec {
        id: id.into(), name: name.into(), method: "GET".into(), url: "https://example.com/v1".into(),
        path_params: vec![], params: vec![], headers: vec![], auth: AuthConfig::None, body: BodyConfig::None,
        assertions: vec![], extractors: vec![], examples: vec![], timeout_ms: 5000, follow_redirects: true,
        verify_tls: true, use_cookie_jar: true, description: String::new(),
        pre_request_script: String::new(), post_response_script: String::new(), status_tag: String::new(),
    }
}

#[tokio::test]
async fn enterprise_accounts_proposals_audit_access_policy_and_encrypted_env_work_end_to_end() {
    let (dir, svc) = (tempfile::tempdir().expect("tmp"), TeamHubService::default());
    let mock = MockRule {
        id: "m1".into(), name: "Ping".into(), method: "GET".into(), path: "/ping".into(), match_prefix: false,
        status: 200, delay_ms: 0, headers: vec![], body: r#"{"pong":true}"#.into(), enabled: true, hit_count: 0,
    };
    let st = svc.start(0, "Ent Hub".into(), dir.path().to_path_buf(), "<h1>Docs</h1>".into(), vec![mock]).await.expect("start");
    let admin_tok = st.tokens[0].token.clone();

    // 1. Accounts & Login
    let alice = svc.register_user("alice".into(), "s3cr3t!".into(), "editor".into()).expect("register");
    assert_eq!((alice.username.as_str(), alice.role.as_str()), ("alice", "editor"));
    let bad_login = team_hub_login_user(&st.local_url, "alice", "wrong").await.expect("bad login");
    assert!(!bad_login.ok && bad_login.token.is_empty());
    let ok_login = team_hub_login_user(&st.local_url, "alice", "s3cr3t!").await.expect("ok login");
    assert!(ok_login.ok && ok_login.role == "editor" && ok_login.token.starts_with("afhub_"));

    // 2. PR Proposals + Admin Approval + Merge
    let col = CollectionFile {
        id: "c-pr".into(), name: "Billing".into(), file_name: "billing.yaml".into(), description: String::new(),
        auth: AuthConfig::None, headers: vec![], requests: vec![sample_req("r1", "Charge")],
    };
    let submitted = team_hub_submit_proposal(&st.local_url, &ok_login.token, TeamProposal {
        id: String::new(), title: "Add Charge endpoint".into(), collection_id: "c-pr".into(),
        collection_name: "Billing".into(), author: "alice".into(), status: String::new(),
        created_at_ms: 0, collection_json: serde_json::to_string(&col).unwrap(), summary: "New endpoint".into(),
    }).await.expect("submit pr");
    assert_eq!(submitted.status, "open");
    assert!(team_hub_approve_proposal(&st.local_url, &ok_login.token, &submitted.id).await.is_err());
    let approved = team_hub_approve_proposal(&st.local_url, &admin_tok, &submitted.id).await.expect("approve");
    assert_eq!(approved.status, "approved");
    let list_prs = team_hub_list_proposals(&st.local_url, &admin_tok).await.expect("list prs");
    assert_eq!((list_prs.len(), list_prs[0].status.as_str()), (1, "approved"));
    let pulled = team_hub_pull(TeamHubSyncRequest { hub_url: st.local_url.clone(), token: admin_tok.clone(), collection_json: String::new() }).await.expect("pull");
    assert!(pulled.ok && pulled.collections.len() == 1);

    // 3. Docs & Mock Access Protection (password + IP allowlist)
    svc.set_access_policy(TeamHubAccessConfig { password: "team-pass".into(), allowed_ips: vec!["127.0.0.1".into()] });
    let cli = shared_client(false).expect("cli");
    assert_eq!(cli.get(format!("{}/", st.local_url)).send().await.expect("no pwd").status().as_u16(), 401);
    assert_eq!(cli.get(format!("{}/mock/ping", st.local_url)).header("X-Hub-Password", "team-pass").send().await.expect("with pwd").status().as_u16(), 200);
    svc.set_access_policy(TeamHubAccessConfig { password: String::new(), allowed_ips: vec!["10.255.255.1".into()] });
    assert_eq!(cli.get(format!("{}/", st.local_url)).send().await.expect("blocked ip").status().as_u16(), 403);
    svc.set_access_policy(TeamHubAccessConfig::default());

    // 4. Encrypted Team Environment Sync (AES-256-GCM + PBKDF2-SHA256)
    let env_plain = r#"{"baseUrl":"https://api.prod.internal","apiKey":"sk-live-99"}"#;
    let pushed = team_hub_sync_encrypted_env(&st.local_url, &ok_login.token, "vault-pass-42", "push", env_plain).await.expect("enc push");
    assert!(pushed.ok && !pushed.ciphertext_b64.is_empty());
    let wrong_pull = team_hub_sync_encrypted_env(&st.local_url, &ok_login.token, "wrong-pass", "pull", "").await.expect("wrong pull");
    assert!(!wrong_pull.ok && wrong_pull.error.is_some());
    let good_pull = team_hub_sync_encrypted_env(&st.local_url, &ok_login.token, "vault-pass-42", "pull", "").await.expect("good pull");
    assert!(good_pull.ok && good_pull.env_json == env_plain);

    // 5. Audit Log
    let audit = team_hub_list_audit(&st.local_url, &admin_tok).await.expect("audit");
    assert!(audit.iter().any(|e| e.action == "login") && audit.iter().any(|e| e.action == "approve_proposal") && audit.iter().any(|e| e.action == "env_encrypted_push"));
    assert!(!svc.stop().running);
}
