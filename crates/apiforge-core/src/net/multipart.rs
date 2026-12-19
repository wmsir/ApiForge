use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::error::ApiForgeError;
use crate::models::MultipartField;

pub const MAX_MULTIPART_BYTES: usize = 50 * 1024 * 1024;

fn sanitize_quoted_param(input: &str) -> String {
    input
        .chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '"' | '\0'))
        .collect()
}

fn sanitize_content_type(input: &str) -> String {
    input
        .chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0'))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn infer_mime_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("json") => "application/json",
        Some("txt" | "log" | "md") => "text/plain; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("xml") => "application/xml",
        Some("yaml" | "yml") => "application/yaml",
        Some("pdf") => "application/pdf",
        Some("zip") => "application/zip",
        Some("gz" | "gzip") => "application/gzip",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn push_capped(buf: &mut Vec<u8>, bytes: &[u8]) -> Result<(), ApiForgeError> {
    if buf.len().saturating_add(bytes.len()) > MAX_MULTIPART_BYTES {
        return Err(ApiForgeError::InvalidInput(
            "multipart body exceeds 50 MiB limit".into(),
        ));
    }
    buf.extend_from_slice(bytes);
    Ok(())
}

fn append_file_capped(buf: &mut Vec<u8>, file_path: &Path) -> Result<(), ApiForgeError> {
    let sym_meta = std::fs::symlink_metadata(file_path).map_err(|e| {
        ApiForgeError::InvalidInput(format!("cannot access file '{}': {e}", file_path.display()))
    })?;
    if sym_meta.file_type().is_symlink() {
        return Err(ApiForgeError::InvalidInput(format!(
            "multipart file path must not be a symbolic link: {}",
            file_path.display()
        )));
    }
    let file = File::open(file_path).map_err(|e| {
        ApiForgeError::InvalidInput(format!("failed to open file '{}': {e}", file_path.display()))
    })?;
    let meta = file.metadata().map_err(|e| {
        ApiForgeError::InvalidInput(format!("cannot stat file '{}': {e}", file_path.display()))
    })?;
    if !meta.is_file() {
        return Err(ApiForgeError::InvalidInput(format!(
            "multipart file path must be a regular file: {}",
            file_path.display()
        )));
    }
    let remaining = MAX_MULTIPART_BYTES.saturating_sub(buf.len());
    if meta.len() > remaining as u64 {
        return Err(ApiForgeError::InvalidInput(
            "multipart body exceeds 50 MiB limit".into(),
        ));
    }
    buf.reserve((meta.len() as usize).min(remaining).min(8 * 1024 * 1024));

    let mut reader = file.take((remaining as u64).saturating_add(1));
    let mut chunk = [0u8; 32 * 1024];
    let mut read_total = 0usize;
    loop {
        let n = reader.read(&mut chunk).map_err(|e| {
            ApiForgeError::InvalidInput(format!("failed to read file '{}': {e}", file_path.display()))
        })?;
        if n == 0 {
            break;
        }
        read_total = read_total.saturating_add(n);
        if read_total > remaining {
            return Err(ApiForgeError::InvalidInput(
                "multipart body exceeds 50 MiB limit".into(),
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(())
}

/// Builds an RFC 7578 `multipart/form-data` payload in pure Rust with a hard 50 MiB body cap.
pub fn build_multipart_body(fields: &[MultipartField]) -> Result<(String, Vec<u8>), ApiForgeError> {
    let boundary = format!("----ApiForgeBoundary{}", uuid::Uuid::new_v4().simple());
    let est: usize = fields
        .iter()
        .filter(|f| f.enabled && !f.key.trim().is_empty())
        .map(|f| {
            160 + if f.field_type.eq_ignore_ascii_case("file") {
                0
            } else {
                f.value.len()
            }
        })
        .sum::<usize>()
        .min(1024 * 1024);
    let mut body = Vec::with_capacity(est + 64);

    for field in fields
        .iter()
        .filter(|f| f.enabled && !f.key.trim().is_empty())
    {
        let safe_name = sanitize_quoted_param(field.key.trim());
        if safe_name.is_empty() {
            continue;
        }
        let custom_ct = sanitize_content_type(&field.content_type);

        if field.field_type.eq_ignore_ascii_case("file") {
            let raw_path = field.value.trim();
            if raw_path.is_empty() {
                return Err(ApiForgeError::InvalidInput(format!(
                    "file path is empty for multipart field '{safe_name}'"
                )));
            }
            let path = Path::new(raw_path);
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(sanitize_quoted_param)
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| "upload.bin".to_string());
            let mime = if custom_ct.is_empty() {
                infer_mime_from_path(path).to_string()
            } else {
                custom_ct
            };
            let header = format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{safe_name}\"; filename=\"{file_name}\"\r\nContent-Type: {mime}\r\n\r\n"
            );
            push_capped(&mut body, header.as_bytes())?;
            append_file_capped(&mut body, path)?;
            push_capped(&mut body, b"\r\n")?;
        } else {
            let mut header = format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{safe_name}\"\r\n"
            );
            if !custom_ct.is_empty() {
                header.push_str(&format!("Content-Type: {custom_ct}\r\n"));
            }
            header.push_str("\r\n");
            push_capped(&mut body, header.as_bytes())?;
            push_capped(&mut body, field.value.as_bytes())?;
            push_capped(&mut body, b"\r\n")?;
        }
    }

    let closing = format!("--{boundary}--\r\n");
    push_capped(&mut body, closing.as_bytes())?;
    let content_type = format!("multipart/form-data; boundary={boundary}");
    Ok((content_type, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_text_and_file_multipart_and_sanitizes_headers() {
        let dir = tempfile::tempdir().expect("tmp");
        let file_path = dir.path().join("hello.json");
        std::fs::write(&file_path, br#"{"ok":true}"#).expect("write");

        let fields = vec![
            MultipartField {
                key: "title\r\n\"evil".into(),
                value: "Prism".into(),
                field_type: "text".into(),
                content_type: String::new(),
                enabled: true,
            },
            MultipartField {
                key: "skip".into(),
                value: "ignored".into(),
                field_type: "text".into(),
                content_type: String::new(),
                enabled: false,
            },
            MultipartField {
                key: "payload".into(),
                value: file_path.to_string_lossy().to_string(),
                field_type: "file".into(),
                content_type: String::new(),
                enabled: true,
            },
        ];

        let (ct, body) = build_multipart_body(&fields).expect("multipart");
        assert!(ct.starts_with("multipart/form-data; boundary=----ApiForgeBoundary"));
        let text = String::from_utf8(body).expect("utf8");
        assert!(text.contains("name=\"titleevil\""));
        assert!(!text.contains("skip"));
        assert!(text.contains("filename=\"hello.json\""));
        assert!(text.contains("Content-Type: application/json"));
        assert!(text.contains(r#"{"ok":true}"#));
        assert!(!text.contains(&dir.path().to_string_lossy().to_string()));
    }

    #[test]
    fn rejects_directory_and_missing_file() {
        let dir = tempfile::tempdir().expect("tmp");
        let err = build_multipart_body(&[MultipartField {
            key: "dir".into(),
            value: dir.path().to_string_lossy().to_string(),
            field_type: "file".into(),
            content_type: String::new(),
            enabled: true,
        }]);
        assert!(err.is_err());

        let missing = build_multipart_body(&[MultipartField {
            key: "missing".into(),
            value: dir.path().join("nope.bin").to_string_lossy().to_string(),
            field_type: "file".into(),
            content_type: String::new(),
            enabled: true,
        }]);
        assert!(missing.is_err());
    }
}
