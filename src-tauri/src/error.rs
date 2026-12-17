use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ApiForgeError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Serialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("YAML error: {0}")]
    Yaml(#[from] serde_yaml::Error),

    #[error("HTTP error: {0}")]
    Http(String),

    #[error("Invalid URL: {0}")]
    InvalidUrl(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Workspace error: {0}")]
    Workspace(String),

    #[error("Stream error: {0}")]
    Stream(String),

    #[error("Server error: {0}")]
    Server(String),

    #[error("License invalid: {0}")]
    LicenseInvalid(String),

    #[error("License expired on {0}")]
    LicenseExpired(String),

    #[error("Pro license required for: {0}")]
    ProRequired(String),
}

impl ApiForgeError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Io(_) => "IO_ERROR",
            Self::Json(_) => "JSON_ERROR",
            Self::Yaml(_) => "YAML_ERROR",
            Self::Http(_) => "HTTP_ERROR",
            Self::InvalidUrl(_) => "INVALID_URL",
            Self::InvalidInput(_) => "INVALID_INPUT",
            Self::Workspace(_) => "WORKSPACE_ERROR",
            Self::Stream(_) => "STREAM_ERROR",
            Self::Server(_) => "SERVER_ERROR",
            Self::LicenseInvalid(_) => "LICENSE_INVALID",
            Self::LicenseExpired(_) => "LICENSE_EXPIRED",
            Self::ProRequired(_) => "PRO_REQUIRED",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerializedError {
    code: &'static str,
    message: String,
}

impl Serialize for ApiForgeError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        SerializedError {
            code: self.code(),
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}
