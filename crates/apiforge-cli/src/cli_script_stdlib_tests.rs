use crate::cli_script::{eval_post_script, eval_pre_script, ScriptEvalContext};
use super::{b64_encode, format_dayjs_utc, sha512};
use apiforge_core::net::aws_sigv4::{hex_lower, hmac_sha256};

#[test]
fn verifies_cryptojs_hashes_hmac_and_encodings() {
    assert_eq!(
        hex_lower(&sha512(b"abc")),
        "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
    );
    let mut vars = Vec::new();
    let script = r#"
        pm.environment.set("md5", CryptoJS.MD5("abc").toString());
        pm.environment.set("sha256", CryptoJS.SHA256("abc").toString(CryptoJS.enc.Hex));
        pm.environment.set("sha512", CryptoJS.SHA512("abc"));
        pm.environment.set("hmac", CryptoJS.HmacSHA256("msg", "secret").toString(CryptoJS.enc.Base64));
        pm.environment.set("b64", CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse("hello")));
        pm.environment.set("hex", CryptoJS.enc.Hex.stringify("hi"));
    "#;
    eval_pre_script(script, &mut vars);
    let get = |k: &str| vars.iter().find(|v| v.key == k).map(|v| v.value.as_str()).unwrap_or("");
    assert_eq!(get("md5"), "900150983cd24fb0d6963f7d28e17f72");
    assert_eq!(get("sha256"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert!(get("sha512").starts_with("ddaf35a193617aba"));
    assert_eq!(get("hmac"), b64_encode(&hmac_sha256(b"secret", b"msg")));
    assert_eq!(get("b64"), "aGVsbG8=");
    assert_eq!(get("hex"), "6869");
}

#[test]
fn evaluates_dayjs_lodash_faker_json_and_array_methods() {
    assert_eq!(format_dayjs_utc(1_700_000_000_000, "YYYY-MM-DD HH:mm:ss"), "2023-11-14 22:13:20");
    let mut vars = Vec::new();
    let ctx = ScriptEvalContext {
        status: Some(200),
        body: r#"{"user":{"name":"Alice","roles":["dev","admin","dev"]},"extra":1}"#,
        headers: &[],
        duration_ms: 12,
    };
    let script = r#"
        const parsed = JSON.parse(pm.response.text());
        const roles = _.uniq(_.get(parsed, "user.roles"));
        const picked = _.pick(parsed, ["extra"]);
        pm.environment.set("ts", dayjs(1700000000000).format("YYYY-MM-DD HH:mm:ss"));
        pm.environment.set("camel", _.camelCase("hello_world-api"));
        pm.environment.set("emptyArr", _.isEmpty([]));
        pm.environment.set("roleCount", roles.length);
        pm.environment.set("hasAdmin", roles.includes("admin"));
        pm.environment.set("pickedJson", JSON.stringify(picked));
        pm.environment.set("uid", $faker.uuid());
        pm.environment.set("mail", $faker.email());
        pm.environment.set("fname", $faker.fullName());
        pm.environment.set("num", $faker.int(10, 20));
    "#;
    eval_post_script(script, &ctx, &mut vars);
    let get = |k: &str| vars.iter().find(|v| v.key == k).map(|v| v.value.as_str()).unwrap_or("");
    assert_eq!(get("ts"), "2023-11-14 22:13:20");
    assert_eq!(get("camel"), "helloWorldApi");
    assert_eq!(get("emptyArr"), "true");
    assert_eq!(get("roleCount"), "2");
    assert_eq!(get("hasAdmin"), "true");
    assert_eq!(get("pickedJson"), r#"{"extra":1}"#);
    assert_eq!(get("uid").len(), 36);
    assert!(get("mail").contains('@'));
    assert!(get("fname").contains(' '));
    let n: i64 = get("num").parse().expect("int");
    assert!((10..=20).contains(&n));
}
