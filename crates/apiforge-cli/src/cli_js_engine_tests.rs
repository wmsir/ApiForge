use super::*;

#[test]
fn executes_es2023_pm_assertions_headers_and_var_diffs() {
    let mut env = HashMap::new();
    env.insert("baseUrl".to_string(), "https://api.example.com".to_string());
    env.insert("token".to_string(), "old_tok".to_string());
    let headers = r#"{"Content-Type":"application/json","X-Request-Id":"req-99"}"#;
    let body = r#"{"ok":true,"user":{"id":42,"name":"Ada"},"items":[1,2,2,3]}"#;
    let script = r#"
        const data = pm.response.json();
        const name = data?.user?.name ?? 'anon';
        console.log('user:', name);
        console.warn('check header', pm.response.headers.get('x-request-id'));
        pm.environment.set('token', 'new_tok');
        pm.environment.unset('baseUrl');
        pm.globals.set('gKey', 'gVal');
        pm.collectionVariables.set('cKey', 'cVal');
        pm.variables.set('vKey', 'vVal');
        pm.execution.setNextRequest('Step 2');
        pm.test('status and body checks', () => {
            pm.expect(pm.response.code).to.equal(200);
            pm.expect(pm.response.status).to.eql('OK');
            pm.expect(data.ok).to.be.true;
            pm.expect(false).to.be.false;
            pm.expect(data.user).to.have.property('id', 42);
            pm.expect(data.items).to.be.a('array');
            pm.expect(data.user.id).to.be.above(10);
            pm.expect(data.user.id).to.be.below(100);
            pm.expect(pm.response.text()).to.include('Ada');
            pm.expect(pm.variables.get('cKey')).to.eql('cVal');
        });
    "#;
    let res = run_cli_es_script(script, 200, body, headers, &env);
    assert!(res.ok, "unexpected error: {:?}", res.error);
    assert_eq!(res.tests.len(), 1);
    assert!(res.tests[0].1, "test failed: {:?}", res.tests[0].2);
    assert_eq!(res.next_request.as_deref(), Some("Step 2"));
    assert_eq!(res.env_updates.get("token").map(String::as_str), Some("new_tok"));
    assert!(!res.env_updates.contains_key("baseUrl"));
    assert!(res.logs.iter().any(|l| l.contains("user: Ada")));
    assert!(res.logs.iter().any(|l| l.contains("[warn] check header req-99")));
    assert!(res.var_diffs.iter().any(|d| {
        d.scope == "environment"
            && d.key == "token"
            && d.before.as_deref() == Some("old_tok")
            && d.after.as_deref() == Some("new_tok")
    }));
    assert!(res.var_diffs.iter().any(|d| {
        d.scope == "environment" && d.key == "baseUrl" && d.before.as_deref() == Some("https://api.example.com") && d.after.is_none()
    }));
}

#[test]
fn provides_crypto_base64_dayjs_lodash_and_faker_stdlib() {
    let env = HashMap::new();
    let script = r#"
        const sha = CryptoJS.SHA256('abc').toString(CryptoJS.enc.Hex);
        const md5 = CryptoJS.MD5('abc').toString();
        const b64 = btoa('hello');
        const dec = atob(b64);
        const formatted = dayjs('2026-05-04T03:02:01Z').format('YYYY-MM-DD HH:mm:ss');
        const picked = _.pick({ a: 1, b: 2, c: 3 }, ['a', 'c']);
        const got = _.get({ user: { roles: ['admin', 'qa'] } }, 'user.roles[1]');
        const uniq = _.uniq([1, 2, 2, 3]);
        const camel = _.camelCase('hello_world-api');
        const uid = $faker.uuid();
        const mail = $faker.email();
        const full = $faker.fullName();
        const num = $faker.int(10, 20);
        pm.environment.set('sha', sha);
        pm.environment.set('md5', md5);
        pm.test('stdlib checks', () => {
            pm.expect(sha).to.eql('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
            pm.expect(md5).to.eql('900150983cd24fb0d6963f7d28e17f72');
            pm.expect(b64).to.eql('aGVsbG8=');
            pm.expect(dec).to.eql('hello');
            pm.expect(formatted).to.eql('2026-05-04 03:02:01');
            pm.expect(picked).to.eql({ a: 1, c: 3 });
            pm.expect(got).to.eql('qa');
            pm.expect(uniq).to.eql([1, 2, 3]);
            pm.expect(camel).to.eql('helloWorldApi');
            pm.expect(_.isEmpty({})).to.be.true;
            pm.expect(uid.length).to.eql(36);
            pm.expect(mail).to.include('@example.com');
            pm.expect(full).to.include(' ');
            pm.expect(num).to.be.least(10);
            pm.expect(num).to.be.most(20);
        });
    "#;
    let res = run_cli_es_script(script, 200, "{}", "{}", &env);
    assert!(res.ok, "unexpected error: {:?}", res.error);
    assert_eq!(res.tests.len(), 1);
    assert!(res.tests[0].1, "stdlib assertion failed: {:?}", res.tests[0].2);
    assert_eq!(
        res.env_updates.get("sha").map(String::as_str),
        Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    );
    assert_eq!(res.env_updates.get("md5").map(String::as_str), Some("900150983cd24fb0d6963f7d28e17f72"));
}

#[test]
fn enforces_loop_limit_and_reports_failing_assertions() {
    let env = HashMap::new();
    let loop_res = run_cli_es_script("console.log('before'); while (true) {}", 200, "{}", "{}", &env);
    assert!(!loop_res.ok);
    assert!(loop_res.error.is_some());
    assert!(loop_res.logs.iter().any(|l| l == "before"));

    let fail_res = run_cli_es_script(
        "pm.test('should fail', () => { pm.expect(200).to.equal(500); });",
        200,
        "{}",
        "{}",
        &env,
    );
    assert!(fail_res.ok);
    assert_eq!(fail_res.tests.len(), 1);
    assert!(!fail_res.tests[0].1);
    assert!(fail_res.tests[0].2.is_some());

    let empty = run_cli_es_script("   ", 200, "", "{}", &env);
    assert!(empty.ok && empty.tests.is_empty() && empty.error.is_none());
}
