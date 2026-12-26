use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsdlOperationInfo {
    pub name: String,
    pub soap_action: String,
    pub endpoint: String,
    pub target_namespace: String,
    pub input_fields: Vec<String>,
    pub soap_envelope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsdlParseResult {
    pub ok: bool,
    pub service_name: String,
    pub target_namespace: String,
    pub endpoint: String,
    pub operations: Vec<WsdlOperationInfo>,
    pub collection: CollectionFile,
    pub warnings: Vec<String>,
}

fn local_name(tag: &str) -> &str {
    tag.rsplit_once(':').map(|(_, l)| l).unwrap_or(tag)
}

fn attr_val(tag: &str, name: &str) -> Option<String> {
    for q in ['"', '\''] {
        let pat = format!("{name}={q}");
        if let Some(pos) = tag.find(&pat) {
            let s = pos + pat.len();
            if let Some(e) = tag[s..].find(q) {
                return Some(tag[s..s + e].trim().to_string());
            }
        }
    }
    None
}

fn open_tags(xml: &str, wanted: &str) -> Vec<(usize, String)> {
    let (mut out, mut i) = (Vec::new(), 0usize);
    while i < xml.len() {
        let Some(rel) = xml[i..].find('<') else { break };
        let s = i + rel;
        if xml[s..].starts_with("<!--") {
            i = xml[s..].find("-->").map(|p| s + p + 3).unwrap_or(xml.len());
            continue;
        }
        let Some(gt) = xml[s..].find('>') else { break };
        let end = s + gt + 1;
        let inner = xml[s + 1..end - 1].trim();
        if !inner.starts_with('/') && !inner.starts_with('?') && !inner.starts_with('!') {
            let raw = inner.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
            if local_name(raw).eq_ignore_ascii_case(wanted) {
                out.push((end, xml[s..end].to_string()));
            }
        }
        i = end;
    }
    out
}

fn block_body<'a>(xml: &'a str, after_open: usize, wanted: &str) -> Option<&'a str> {
    let (mut depth, mut pos) = (1usize, after_open);
    while pos < xml.len() {
        let s = pos + xml[pos..].find('<')?;
        if xml[s..].starts_with("<!--") {
            pos = xml[s..].find("-->").map(|p| s + p + 3).unwrap_or(xml.len());
            continue;
        }
        let end = s + xml[s..].find('>')? + 1;
        let inner = xml[s + 1..end - 1].trim();
        if let Some(closing) = inner.strip_prefix('/') {
            if local_name(closing.split_whitespace().next().unwrap_or("")).eq_ignore_ascii_case(wanted) {
                depth -= 1;
                if depth == 0 { return Some(&xml[after_open..s]); }
            }
        } else if !inner.ends_with('/') && !inner.starts_with('?') && !inner.starts_with('!') {
            let raw = inner.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
            if local_name(raw).eq_ignore_ascii_case(wanted) { depth += 1; }
        }
        pos = end;
    }
    None
}

fn extract_schema_fields(xml: &str) -> BTreeMap<String, Vec<String>> {
    let mut map = BTreeMap::new();
    for kind in ["element", "complexType"] {
        for (end, tag) in open_tags(xml, kind) {
            if tag.trim_end().ends_with("/>") { continue; }
            let Some(name) = attr_val(&tag, "name") else { continue };
            let Some(body) = block_body(xml, end, kind) else { continue };
            let fields: Vec<String> = open_tags(body, "element").into_iter().filter_map(|(_, t)| attr_val(&t, "name")).collect();
            if !fields.is_empty() { map.entry(name).or_insert(fields); }
        }
    }
    map
}

fn extract_message_parts(xml: &str) -> BTreeMap<String, Vec<String>> {
    let mut msgs = BTreeMap::new();
    for (end, tag) in open_tags(xml, "message") {
        if tag.trim_end().ends_with("/>") { continue; }
        let (Some(name), Some(body)) = (attr_val(&tag, "name"), block_body(xml, end, "message")) else { continue };
        let parts: Vec<String> = open_tags(body, "part").into_iter().filter_map(|(_, t)| {
            attr_val(&t, "element").map(|e| local_name(&e).to_string()).or_else(|| attr_val(&t, "name"))
        }).collect();
        if !parts.is_empty() { msgs.insert(name, parts); }
    }
    msgs
}

fn extract_binding_actions(xml: &str) -> BTreeMap<String, String> {
    let mut actions = BTreeMap::new();
    for (bend, btag) in open_tags(xml, "binding") {
        if btag.trim_end().ends_with("/>") { continue; }
        let Some(bbody) = block_body(xml, bend, "binding") else { continue };
        for (oend, otag) in open_tags(bbody, "operation") {
            let Some(op_name) = attr_val(&otag, "name") else { continue };
            if otag.trim_end().ends_with("/>") { continue; }
            if let Some(obody) = block_body(bbody, oend, "operation") {
                if let Some(act) = open_tags(obody, "operation").into_iter().find_map(|(_, t)| attr_val(&t, "soapAction")) {
                    actions.insert(op_name, act);
                }
            }
        }
    }
    actions
}

fn build_soap_envelope(op_name: &str, target_ns: &str, fields: &[String]) -> String {
    let ns = if target_ns.is_empty() { "http://tempuri.org/" } else { target_ns };
    let inner = if fields.is_empty() {
        format!("    <tns:{op_name}/>")
    } else {
        let rows: Vec<String> = fields.iter().map(|f| format!("      <tns:{f}>{{{{{f}}}}}</tns:{f}>")).collect();
        format!("    <tns:{op_name}>\n{}\n    </tns:{op_name}>", rows.join("\n"))
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <soapenv:Envelope xmlns:soapenv=\"http://schemas.xmlsoap.org/soap/envelope/\" xmlns:tns=\"{ns}\">\n\
         \x20\x20<soapenv:Header/>\n\x20\x20<soapenv:Body>\n{inner}\n\x20\x20</soapenv:Body>\n</soapenv:Envelope>"
    )
}

/// Parses a WSDL 1.1 XML document into structured SOAP operations and a ready-to-run `CollectionFile`.
pub fn parse_wsdl_to_collection(wsdl_xml: &str) -> Result<WsdlParseResult, ApiForgeError> {
    let xml = wsdl_xml.trim_start_matches('\u{feff}').trim();
    if xml.is_empty() || !xml.contains('<') {
        return Err(ApiForgeError::InvalidInput("WSDL XML content is empty or invalid".into()));
    }
    let mut warnings = Vec::new();
    let target_namespace = open_tags(xml, "definitions").into_iter().find_map(|(_, t)| attr_val(&t, "targetNamespace"))
        .or_else(|| open_tags(xml, "schema").into_iter().find_map(|(_, t)| attr_val(&t, "targetNamespace")))
        .unwrap_or_default();
    let service_name = open_tags(xml, "service").into_iter().find_map(|(_, t)| attr_val(&t, "name"))
        .or_else(|| open_tags(xml, "definitions").into_iter().find_map(|(_, t)| attr_val(&t, "name")))
        .unwrap_or_else(|| "SOAP Service".into());
    let endpoint = open_tags(xml, "address").into_iter().find_map(|(_, t)| attr_val(&t, "location")).unwrap_or_else(|| {
        warnings.push("No <soap:address location> found; defaulted endpoint to http://localhost/soap".into());
        "http://localhost/soap".into()
    });
    let (soap_actions, schema_fields, msg_parts) = (extract_binding_actions(xml), extract_schema_fields(xml), extract_message_parts(xml));

    let (mut op_order, mut seen) = (Vec::new(), BTreeSet::new());
    for (pend, ptag) in open_tags(xml, "portType") {
        if ptag.trim_end().ends_with("/>") { continue; }
        let Some(pbody) = block_body(xml, pend, "portType") else { continue };
        for (oend, otag) in open_tags(pbody, "operation") {
            let Some(name) = attr_val(&otag, "name") else { continue };
            if !seen.insert(name.clone()) { continue; }
            let input_msg = if otag.trim_end().ends_with("/>") {
                None
            } else {
                block_body(pbody, oend, "operation").and_then(|ob| {
                    open_tags(ob, "input").into_iter().find_map(|(_, it)| attr_val(&it, "message").map(|m| local_name(&m).to_string()))
                })
            };
            op_order.push((name, input_msg));
        }
    }
    if op_order.is_empty() {
        for name in soap_actions.keys() {
            if seen.insert(name.clone()) { op_order.push((name.clone(), None)); }
        }
    }
    if op_order.is_empty() { warnings.push("No WSDL operations discovered in <portType> or <binding>".into()); }

    let (mut operations, mut requests) = (Vec::with_capacity(op_order.len()), Vec::with_capacity(op_order.len()));
    for (op_name, input_msg) in op_order {
        let soap_action = soap_actions.get(&op_name).cloned().unwrap_or_default();
        let input_fields = schema_fields.get(&op_name)
            .or_else(|| schema_fields.get(&format!("{op_name}Request")))
            .cloned()
            .or_else(|| {
                input_msg.as_deref().and_then(|m| {
                    msg_parts.get(m).and_then(|parts| parts.first().and_then(|p| schema_fields.get(p).cloned()).or_else(|| Some(parts.clone())))
                })
            })
            .unwrap_or_default();
        let soap_envelope = build_soap_envelope(&op_name, &target_namespace, &input_fields);
        let soap_action_hdr = if soap_action.starts_with('"') { soap_action.clone() } else { format!("\"{soap_action}\"") };
        requests.push(HttpRequestSpec {
            id: format!("wsdl-{}", uuid::Uuid::new_v4()), name: op_name.clone(), method: "POST".into(), url: endpoint.clone(),
            path_params: Vec::new(), params: Vec::new(),
            headers: vec![
                KeyValueItem { key: "Content-Type".into(), value: "text/xml; charset=utf-8".into(), enabled: true },
                KeyValueItem { key: "SOAPAction".into(), value: soap_action_hdr, enabled: true },
            ],
            auth: AuthConfig::None,
            body: BodyConfig::Raw { content: soap_envelope.clone(), content_type: "text/xml; charset=utf-8".into() },
            assertions: Vec::new(), extractors: Vec::new(), examples: Vec::new(),
            timeout_ms: 15_000, follow_redirects: true, verify_tls: true, use_cookie_jar: true,
            description: format!("SOAP 1.1 operation {op_name} ({target_namespace})"),
            pre_request_script: String::new(), post_response_script: String::new(), status_tag: String::new(),
        });
        operations.push(WsdlOperationInfo {
            name: op_name, soap_action, endpoint: endpoint.clone(),
            target_namespace: target_namespace.clone(), input_fields, soap_envelope,
        });
    }
    let collection = CollectionFile {
        id: format!("wsdl-col-{}", uuid::Uuid::new_v4()), name: service_name.clone(),
        file_name: format!("{}.yaml", service_name.to_ascii_lowercase().replace(' ', "_")),
        description: format!("Imported from WSDL 1.1 ({target_namespace})"),
        auth: AuthConfig::None, headers: Vec::new(), requests,
    };
    Ok(WsdlParseResult { ok: !operations.is_empty(), service_name, target_namespace, endpoint, operations, collection, warnings })
}

#[cfg(test)]
#[path = "wsdl_parser_tests.rs"]
mod tests;
