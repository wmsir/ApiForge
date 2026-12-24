use super::*;

#[test]
fn sha256_and_hmac_match_standard_vectors() {
    assert_eq!(
        hex_lower(&sha256(b"")),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        hex_lower(&sha256(b"abc")),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        hex_lower(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

#[test]
fn signs_aws_sigv4_deterministically() {
    let url = url::Url::parse("https://iam.amazonaws.com/?Version=2010-05-08&Action=ListUsers")
        .expect("url");
    let mut headers = HeaderMap::new();
    let creds = AwsSigV4Credentials {
        access_key: "AKIDEXAMPLE",
        secret_key: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
        service: "iam",
        session_token: "",
    };
    // 2015-08-30T12:36:00Z = 1440938160
    sign_aws_sigv4_at(&Method::GET, &url, &mut headers, b"", &creds, 1_440_938_160);
    let auth = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    assert!(auth.starts_with(
        "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request"
    ));
    assert!(auth.contains("SignedHeaders=host;x-amz-content-sha256;x-amz-date"));
    assert!(auth.ends_with(
        "Signature=65f031d93b4631aedf16a8f7f830cdc8ce2bc5276c307b5a2cc2143d4b68e323"
    ));
    assert_eq!(
        headers.get("x-amz-date").and_then(|v| v.to_str().ok()),
        Some("20150830T123600Z")
    );
}
