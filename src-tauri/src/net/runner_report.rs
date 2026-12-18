use crate::models::CollectionRunStepResult;

pub fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

pub struct ReportSummary<'a> {
    pub collection_name: &'a str,
    pub cancelled: bool,
    pub total_steps: usize,
    pub passed_steps: usize,
    pub failed_steps: usize,
    pub total_assertions: usize,
    pub passed_assertions: usize,
    pub total_duration_ms: u64,
    pub steps: &'a [CollectionRunStepResult],
}

pub fn format_markdown_report(s: &ReportSummary<'_>) -> String {
    let mut md = String::new();
    let status_badge = if s.cancelled {
        "CANCELLED"
    } else if s.failed_steps == 0 {
        "PASS"
    } else {
        "FAIL"
    };
    md.push_str(&format!("# ApiForge Collection Run Report — {}\n\n", s.collection_name));
    md.push_str(&format!(
        "- **Status**: `{status_badge}`\n\
         - **Steps**: {}/{} passed ({} failed)\n\
         - **Assertions**: {}/{} passed\n\
         - **Total Duration**: {} ms\n\n",
        s.passed_steps,
        s.total_steps,
        s.failed_steps,
        s.passed_assertions,
        s.total_assertions,
        s.total_duration_ms
    ));

    md.push_str("| # | Method | Name | Status | Latency | Assertions | Result |\n");
    md.push_str("|---|--------|------|--------|---------|------------|--------|\n");
    for step in s.steps {
        let code = step
            .status
            .map(|c| c.to_string())
            .unwrap_or_else(|| "ERR".to_string());
        let a_pass = step.assertions.iter().filter(|a| a.passed).count();
        let a_summary = format!("{a_pass}/{}", step.assertions.len());
        let res = if step.passed { "PASS" } else { "FAIL" };
        let clean_name = step.request_name.replace('|', "\\|");
        md.push_str(&format!(
            "| {} | `{}` | {} | `{}` | {} ms | {} | **{}** |\n",
            step.step_index + 1,
            step.method,
            clean_name,
            code,
            step.duration_ms,
            a_summary,
            res
        ));
    }

    let failed_details: Vec<&CollectionRunStepResult> =
        s.steps.iter().filter(|step| !step.passed).collect();
    if !failed_details.is_empty() {
        md.push_str("\n## Failure Details\n\n");
        for step in failed_details {
            md.push_str(&format!("### {}. {} ({})\n", step.step_index + 1, step.request_name, step.method));
            if let Some(err) = &step.error {
                md.push_str(&format!("- Error: `{err}`\n"));
            }
            for a in step.assertions.iter().filter(|a| !a.passed) {
                md.push_str(&format!(
                    "- Assertion `{:?}` target `{}` expected `{}` got `{}`\n",
                    a.kind, a.target, a.expected, a.actual
                ));
            }
            md.push('\n');
        }
    }

    md
}

pub fn format_junit_xml(
    collection_name: &str,
    total_steps: usize,
    failed_steps: usize,
    total_duration_ms: u64,
    steps: &[CollectionRunStepResult],
) -> String {
    let total_secs = total_duration_ms as f64 / 1000.0;
    let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str(&format!(
        "<testsuites name=\"ApiForge\" tests=\"{total_steps}\" failures=\"{failed_steps}\" time=\"{total_secs:.3}\">\n"
    ));
    xml.push_str(&format!(
        "  <testsuite name=\"{}\" tests=\"{}\" failures=\"{}\" time=\"{:.3}\">\n",
        xml_escape(collection_name),
        steps.len(),
        failed_steps,
        total_secs
    ));

    for s in steps {
        let step_secs = s.duration_ms as f64 / 1000.0;
        let case_name = format!("{} {}", s.method, s.request_name);
        xml.push_str(&format!(
            "    <testcase classname=\"{}\" name=\"{}\" time=\"{:.3}\"",
            xml_escape(collection_name),
            xml_escape(&case_name),
            step_secs
        ));
        if s.passed {
            xml.push_str(" />\n");
        } else {
            let mut reasons = Vec::new();
            if let Some(err) = &s.error {
                reasons.push(format!("Request error: {err}"));
            }
            for a in s.assertions.iter().filter(|a| !a.passed) {
                reasons.push(format!(
                    "{:?} [{}] expected '{}' actual '{}'",
                    a.kind, a.target, a.expected, a.actual
                ));
            }
            if reasons.is_empty() {
                reasons.push(format!(
                    "HTTP status {}",
                    s.status.map(|c| c.to_string()).unwrap_or_else(|| "ERR".into())
                ));
            }
            let summary = reasons.join("; ");
            xml.push_str(">\n");
            xml.push_str(&format!(
                "      <failure message=\"{}\">{}</failure>\n",
                xml_escape(&summary),
                xml_escape(&summary)
            ));
            xml.push_str("    </testcase>\n");
        }
    }

    xml.push_str("  </testsuite>\n</testsuites>\n");
    xml
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AssertionKind, AssertionResult};

    #[test]
    fn formats_markdown_and_junit_xml_with_escaping() {
        let steps = vec![
            CollectionRunStepResult {
                step_index: 0,
                request_id: "r1".into(),
                request_name: "Login <Auth>".into(),
                method: "POST".into(),
                resolved_url: "http://127.0.0.1/login".into(),
                status: Some(200),
                status_text: "OK".into(),
                duration_ms: 42,
                size_bytes: 32,
                passed: true,
                error: None,
                assertions: vec![],
                extracted_vars: vec![],
                response_preview: "{}".into(),
            },
            CollectionRunStepResult {
                step_index: 1,
                request_id: "r2".into(),
                request_name: "Profile & Roles".into(),
                method: "GET".into(),
                resolved_url: "http://127.0.0.1/me".into(),
                status: Some(500),
                status_text: "Internal Server Error".into(),
                duration_ms: 88,
                size_bytes: 16,
                passed: false,
                error: None,
                assertions: vec![AssertionResult {
                    rule_id: "a1".into(),
                    kind: AssertionKind::StatusEquals,
                    target: "".into(),
                    expected: "200".into(),
                    actual: "500".into(),
                    passed: false,
                }],
                extracted_vars: vec![],
                response_preview: "err".into(),
            },
        ];

        let summary = ReportSummary {
            collection_name: "Smoke & Regression",
            cancelled: false,
            total_steps: 2,
            passed_steps: 1,
            failed_steps: 1,
            total_assertions: 1,
            passed_assertions: 0,
            total_duration_ms: 130,
            steps: &steps,
        };
        let md = format_markdown_report(&summary);
        assert!(md.contains("`FAIL`"));
        assert!(md.contains("Login <Auth>"));
        assert!(md.contains("## Failure Details"));

        let xml = format_junit_xml("Smoke & Regression", 2, 1, 130, &steps);
        assert!(xml.contains("Smoke &amp; Regression"));
        assert!(xml.contains("Login &lt;Auth&gt;"));
        assert!(xml.contains("<failure message="));
        assert!(xml.contains("</testsuites>"));
    }
}
