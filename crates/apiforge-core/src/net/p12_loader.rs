use std::path::Path;

use crate::error::ApiForgeError;

const MAX_P12_BYTES: u64 = 4 * 1024 * 1024;

/// Loads a PKCS#12 (`.p12` / `.pfx`) client certificate bundle into in-memory PEM (cert + key)
/// without writing temporary files or passing the passphrase via CLI arguments.
pub fn load_pkcs12_as_pem(p12_path: &Path, passphrase: &str) -> Result<Vec<u8>, ApiForgeError> {
    if p12_path.as_os_str().is_empty() {
        return Err(ApiForgeError::InvalidInput("PKCS#12 file path is required".into()));
    }
    let meta = std::fs::metadata(p12_path).map_err(|e| {
        ApiForgeError::InvalidInput(format!("cannot read PKCS#12 file '{}': {e}", p12_path.display()))
    })?;
    if !meta.is_file() { return Err(ApiForgeError::InvalidInput("PKCS#12 path must be a regular file".into())); }
    if meta.len() == 0 { return Err(ApiForgeError::InvalidInput("PKCS#12 file is empty".into())); }
    if meta.len() > MAX_P12_BYTES { return Err(ApiForgeError::InvalidInput("PKCS#12 file exceeds 4 MiB size limit".into())); }
    convert_pkcs12_platform(p12_path, passphrase)
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn convert_pkcs12_platform(_p12_path: &Path, _passphrase: &str) -> Result<Vec<u8>, ApiForgeError> {
    Err(ApiForgeError::InvalidInput(
        "PKCS#12 (.p12/.pfx) conversion is unavailable on mobile platforms; please export and provide .pem files instead".into(),
    ))
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
fn extract_and_validate_pem(raw: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    let mut cleaned = String::new();
    let (mut in_block, mut has_cert, mut has_key) = (false, false, false);
    for trimmed in String::from_utf8_lossy(raw).lines().map(str::trim) {
        if trimmed.starts_with("-----BEGIN ") && trimmed.ends_with("-----") {
            in_block = true;
            if trimmed.contains("CERTIFICATE") { has_cert = true; }
            if trimmed.contains("PRIVATE KEY") { has_key = true; }
            cleaned.push_str(trimmed);
            cleaned.push('\n');
        } else if trimmed.starts_with("-----END ") && trimmed.ends_with("-----") && in_block {
            cleaned.push_str(trimmed);
            cleaned.push('\n');
            in_block = false;
        } else if in_block && !trimmed.is_empty() {
            cleaned.push_str(trimmed);
            cleaned.push('\n');
        }
    }
    if !has_cert || !has_key {
        return Err(ApiForgeError::InvalidInput("PKCS#12 bundle must contain both certificate and private key".into()));
    }
    Ok(cleaned.into_bytes())
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn run_with_stdin(
    bin: &str,
    args: &[&std::ffi::OsStr],
    extra_env: Option<(&str, &std::ffi::OsStr)>,
    stdin_line: &str,
) -> Result<std::process::Output, std::io::Error> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let mut cmd = Command::new(bin);
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some((k, v)) = extra_env { cmd.env(k, v); }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn()?;
    let mut input = stdin_line.as_bytes().to_vec();
    input.push(b'\n');
    let writer = child.stdin.take().map(|mut s| std::thread::spawn(move || { let _ = s.write_all(&input); }));
    let output = child.wait_with_output()?;
    if let Some(handle) = writer { let _ = handle.join(); }
    Ok(output)
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn try_openssl_pkcs12(p12_path: &Path, passphrase: &str) -> Result<Option<Vec<u8>>, ApiForgeError> {
    use std::ffi::OsStr;

    #[cfg(target_os = "windows")]
    let bins = ["openssl", r"C:\Program Files\Git\usr\bin\openssl.exe", r"C:\Program Files\Git\mingw64\bin\openssl.exe"];
    #[cfg(not(target_os = "windows"))]
    let bins = ["openssl"];

    let p = p12_path.as_os_str();
    let base: [&OsStr; 6] = [OsStr::new("pkcs12"), OsStr::new("-in"), p, OsStr::new("-nodes"), OsStr::new("-passin"), OsStr::new("stdin")];
    let legacy: [&OsStr; 7] = [OsStr::new("pkcs12"), OsStr::new("-legacy"), OsStr::new("-in"), p, OsStr::new("-nodes"), OsStr::new("-passin"), OsStr::new("stdin")];

    for bin in bins {
        let mut out = match run_with_stdin(bin, &base, None, passphrase) {
            Ok(o) => o,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(ApiForgeError::InvalidInput(format!("failed to invoke openssl: {e}"))),
        };
        if !out.status.success() {
            let err_txt = String::from_utf8_lossy(&out.stderr);
            if err_txt.contains("unsupported") || err_txt.contains("legacy") || err_txt.contains("RC2") {
                if let Ok(retry) = run_with_stdin(bin, &legacy, None, passphrase) {
                    if retry.status.success() { out = retry; }
                }
            }
        }
        if out.status.success() { return extract_and_validate_pem(&out.stdout).map(Some); }
        let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(ApiForgeError::InvalidInput(if detail.is_empty() {
            "failed to decode PKCS#12 bundle (invalid file or passphrase)".into()
        } else {
            format!("failed to decode PKCS#12 bundle: {detail}")
        }));
    }
    Ok(None)
}

#[cfg(target_os = "windows")]
fn try_windows_powershell_pkcs12(p12_path: &Path, passphrase: &str) -> Result<Vec<u8>, ApiForgeError> {
    use std::ffi::OsStr;

    const PS_SCRIPT: &str = concat!(
        "$ErrorActionPreference='Stop';$pw=[Console]::In.ReadLine();if($null -eq $pw){$pw=''};",
        "$f=[System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable -bor ",
        "[System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet;",
        "$c=[System.Security.Cryptography.X509Certificates.X509Certificate2]::new($env:APIFORGE_P12_PATH,$pw,$f);",
        "try{$cb=[Convert]::ToBase64String($c.RawData,[Base64FormattingOptions]::InsertLineBreaks);",
        "Write-Output \"-----BEGIN CERTIFICATE-----`n$cb`n-----END CERTIFICATE-----\";",
        "$k=[System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c);",
        "if($null -eq $k){$k=[System.Security.Cryptography.X509Certificates.ECDsaCertificateExtensions]::GetECDsaPrivateKey($c)};",
        "if($null -eq $k){throw 'No exportable RSA or ECDSA private key found'};",
        "if($k.PSObject.Methods['ExportPkcs8PrivateKey']){",
        "$kb=[Convert]::ToBase64String($k.ExportPkcs8PrivateKey(),[Base64FormattingOptions]::InsertLineBreaks);",
        "Write-Output \"-----BEGIN PRIVATE KEY-----`n$kb`n-----END PRIVATE KEY-----\";",
        "}elseif($k.PSObject.Properties['Key'] -and $k.Key){",
        "$kb=[Convert]::ToBase64String($k.Key.Export([System.Security.Cryptography.CngKeyBlobFormat]::Pkcs8PrivateBlob),[Base64FormattingOptions]::InsertLineBreaks);",
        "Write-Output \"-----BEGIN PRIVATE KEY-----`n$kb`n-----END PRIVATE KEY-----\";",
        "}else{throw 'Private key export requires OpenSSL or PowerShell 7+'}}finally{$c.Dispose()}"
    );
    let args = [OsStr::new("-NoProfile"), OsStr::new("-NonInteractive"), OsStr::new("-Command"), OsStr::new(PS_SCRIPT)];
    for shell in ["pwsh", "powershell"] {
        let out = match run_with_stdin(shell, &args, Some(("APIFORGE_P12_PATH", p12_path.as_os_str())), passphrase) {
            Ok(o) => o,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(ApiForgeError::InvalidInput(format!("PowerShell PKCS#12 export failed: {e}"))),
        };
        if out.status.success() { return extract_and_validate_pem(&out.stdout); }
        let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(ApiForgeError::InvalidInput(format!(
            "Windows PKCS#12 export failed: {}",
            if detail.is_empty() { "invalid bundle or passphrase" } else { &detail }
        )));
    }
    Err(ApiForgeError::InvalidInput("neither openssl nor PowerShell is available to convert PKCS#12".into()))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn convert_pkcs12_platform(p12_path: &Path, passphrase: &str) -> Result<Vec<u8>, ApiForgeError> {
    if let Some(pem) = try_openssl_pkcs12(p12_path, passphrase)? { return Ok(pem); }
    #[cfg(target_os = "windows")]
    { try_windows_powershell_pkcs12(p12_path, passphrase) }
    #[cfg(not(target_os = "windows"))]
    { Err(ApiForgeError::InvalidInput("openssl CLI not found in PATH; install openssl or convert PKCS#12 to .pem files".into())) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_directory_empty_oversized_and_invalid_p12_files() {
        let dir = tempfile::tempdir().expect("tmp");
        assert!(load_pkcs12_as_pem(Path::new(""), "").is_err());
        assert!(load_pkcs12_as_pem(&dir.path().join("missing.p12"), "pw").is_err());
        assert!(load_pkcs12_as_pem(dir.path(), "pw").is_err());

        let empty = dir.path().join("empty.p12");
        std::fs::write(&empty, b"").expect("write empty");
        assert!(load_pkcs12_as_pem(&empty, "").is_err());

        let big = dir.path().join("big.p12");
        std::fs::write(&big, vec![0u8; (MAX_P12_BYTES as usize) + 8]).expect("write big");
        assert!(load_pkcs12_as_pem(&big, "").is_err());

        let bad = dir.path().join("corrupt.p12");
        std::fs::write(&bad, b"not-a-valid-pkcs12-bundle").expect("write bad");
        assert!(load_pkcs12_as_pem(&bad, "secret").is_err());

        let ok = extract_and_validate_pem(
            b"Bag Attributes\n-----BEGIN CERTIFICATE-----\nQUFB\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nQkJC\n-----END PRIVATE KEY-----\n",
        ).expect("valid pem");
        assert!(String::from_utf8_lossy(&ok).starts_with("-----BEGIN CERTIFICATE-----"));
        assert!(extract_and_validate_pem(b"-----BEGIN CERTIFICATE-----\nQUFB\n-----END CERTIFICATE-----\n").is_err());
    }
}
