use std::time::{Duration, Instant};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_client::db_mongo::execute_mongodb_cmd;
use crate::net::kafka_wire::{execute_kafka_action, KafkaActionRequest, KafkaMessageItem};

fn default_kafka_port() -> u16 { 9092 }
fn default_mongo_port() -> u16 { 27017 }
fn default_max_messages() -> usize { 50 }
fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTailRequest {
    pub host: String,
    #[serde(default = "default_kafka_port")]
    pub port: u16,
    pub topic: String,
    #[serde(default)]
    pub partition: i32,
    #[serde(default = "default_max_messages")]
    pub max_messages: usize,
    #[serde(default)]
    pub filter_regex: String,
    #[serde(default)]
    pub use_tls: bool,
    #[serde(default)]
    pub sasl_mechanism: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTailResponse {
    pub ok: bool,
    pub topic: String,
    pub partition: i32,
    pub duration_ms: u64,
    pub base_offset: Option<i64>,
    pub latest_offset: Option<i64>,
    pub fetched_count: usize,
    pub matched_count: usize,
    pub lag_estimate: i64,
    pub summary: String,
    pub messages: Vec<KafkaMessageItem>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MongoAggregateRequest {
    pub host: String,
    #[serde(default = "default_mongo_port")]
    pub port: u16,
    #[serde(default)]
    pub database: String,
    pub collection: String,
    pub pipeline_json: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub use_tls: bool,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

/// Fetches latest messages from a Kafka topic partition, optionally filters by regex on key/value,
/// and returns matched tail records along with offset & lag metadata.
pub async fn execute_kafka_tail(req: KafkaTailRequest) -> Result<KafkaTailResponse, ApiForgeError> {
    let (host, topic) = (req.host.trim(), req.topic.trim());
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("Kafka host is required".into()));
    }
    if topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("Kafka topic is required".into()));
    }
    let filter = if req.filter_regex.trim().is_empty() {
        None
    } else {
        Some(
            Regex::new(req.filter_regex.trim())
                .map_err(|e| ApiForgeError::InvalidInput(format!("invalid Kafka filter_regex: {e}")))?,
        )
    };
    let limit = req.max_messages.clamp(1, 200);
    let fetch_cap = if filter.is_some() { 200 } else { limit };
    let started = Instant::now();

    let action_req = KafkaActionRequest {
        host: host.to_string(),
        port: if req.port == 0 { 9092 } else { req.port },
        action: "consume".into(),
        topic: topic.to_string(),
        partition: req.partition,
        key: String::new(),
        payload: String::new(),
        offset: -2,
        max_messages: fetch_cap,
        use_tls: req.use_tls,
        verify_tls: true,
        timeout_ms: req.timeout_ms,
        username: req.username,
        password: req.password,
        sasl_mechanism: req.sasl_mechanism,
        group_id: String::new(),
    };

    let raw = execute_kafka_action(action_req).await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    if !raw.ok {
        return Ok(KafkaTailResponse {
            ok: false,
            topic: topic.to_string(),
            partition: req.partition,
            duration_ms,
            base_offset: raw.base_offset,
            latest_offset: None,
            fetched_count: 0,
            matched_count: 0,
            lag_estimate: 0,
            summary: raw.summary,
            messages: Vec::new(),
            error: raw.error,
        });
    }

    let fetched_count = raw.messages.len();
    let latest_offset = raw.messages.last().map(|m| m.offset).or(raw.base_offset);
    let mut matched: Vec<KafkaMessageItem> = match &filter {
        Some(re) => raw
            .messages
            .into_iter()
            .filter(|m| re.is_match(&m.key) || re.is_match(&m.value))
            .collect(),
        None => raw.messages,
    };
    if matched.len() > limit {
        let drop_n = matched.len() - limit;
        matched.drain(0..drop_n);
    }
    let matched_count = matched.len();
    let lag_estimate = match (latest_offset, matched.last().map(|m| m.offset)) {
        (Some(latest), Some(last_seen)) => latest.saturating_sub(last_seen).max(0),
        (Some(_), None) => fetched_count as i64,
        _ => 0,
    };
    let summary = format!(
        "Tailed {matched_count}/{fetched_count} message(s) from {topic}[{}] (latest={})",
        req.partition,
        latest_offset.map_or_else(|| "none".into(), |o| o.to_string())
    );

    Ok(KafkaTailResponse {
        ok: true,
        topic: topic.to_string(),
        partition: req.partition,
        duration_ms,
        base_offset: raw.base_offset,
        latest_offset,
        fetched_count,
        matched_count,
        lag_estimate,
        summary,
        messages: matched,
        error: None,
    })
}

/// Validates that `pipeline_json` is a JSON array of MongoDB aggregation stage objects.
pub fn validate_mongo_pipeline(pipeline_json: &str) -> Result<Vec<Value>, ApiForgeError> {
    let trimmed = pipeline_json.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("MongoDB aggregation pipeline JSON is required".into()));
    }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid MongoDB pipeline JSON: {e}")))?;
    let arr = parsed
        .as_array()
        .ok_or_else(|| ApiForgeError::InvalidInput("MongoDB pipeline must be a JSON array of stage objects".into()))?;
    for (idx, stage) in arr.iter().enumerate() {
        if !stage.is_object() {
            return Err(ApiForgeError::InvalidInput(format!(
                "MongoDB pipeline stage #{idx} must be a JSON object"
            )));
        }
    }
    Ok(arr.clone())
}

/// Executes a validated MongoDB `aggregate` command via the pure-Rust `OP_MSG` wire protocol.
pub async fn execute_mongo_aggregate(req: MongoAggregateRequest) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    let collection = req.collection.trim();
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("MongoDB host is required".into()));
    }
    if collection.is_empty() {
        return Err(ApiForgeError::InvalidInput("MongoDB collection is required".into()));
    }
    let stages = validate_mongo_pipeline(&req.pipeline_json)?;
    let mut cmd = Map::new();
    cmd.insert("aggregate".into(), Value::String(collection.to_string()));
    cmd.insert("pipeline".into(), Value::Array(stages));
    cmd.insert("cursor".into(), json!({}));

    let db_req = DbQueryRequest {
        engine: "mongodb".into(),
        host: host.to_string(),
        port: if req.port == 0 { 27017 } else { req.port },
        username: req.username,
        password: req.password,
        database: if req.database.trim().is_empty() { "admin".into() } else { req.database.trim().to_string() },
        command: Value::Object(cmd).to_string(),
        timeout_ms: req.timeout_ms,
        use_tls: req.use_tls,
        verify_tls: true,
        ssh_tunnel_id: String::new(),
    };
    let port = db_req.port;
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    execute_mongodb_cmd(&db_req, port, timeout, Instant::now()).await
}

#[cfg(test)]
#[path = "kafka_tail_tests.rs"]
mod tests;
