import type { KeyValueItem } from "../types/api";

export interface PreparedRequest {
  method: string;
  url: string;
  headers: KeyValueItem[];
  basicCurlUser: string | null;
  bodyMode: "none" | "json" | "raw" | "form" | "graphql";
  bodyText: string;
  formFields: KeyValueItem[];
}

function psEscapeSingle(s: string): string {
  return s.replace(/'/g, "''");
}

function jsString(s: string): string {
  return JSON.stringify(s);
}

function goString(s: string): string {
  return JSON.stringify(s);
}

function pyString(s: string): string {
  return JSON.stringify(s);
}

export function genPowerShell(p: PreparedRequest): string {
  const lines: string[] = [];
  if (p.headers.length > 0) {
    lines.push("$headers = @{");
    for (const h of p.headers) {
      lines.push(`  '${psEscapeSingle(h.key)}' = '${psEscapeSingle(h.value)}'`);
    }
    lines.push("}");
  }

  let bodyArg = "";
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("$body = @{");
    for (const f of p.formFields) {
      lines.push(`  '${psEscapeSingle(f.key)}' = '${psEscapeSingle(f.value)}'`);
    }
    lines.push("}");
    bodyArg = " -Body $body";
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`$body = @'\n${p.bodyText}\n'@`);
    bodyArg = " -Body $body";
  }

  const hdrArg = p.headers.length > 0 ? " -Headers $headers" : "";
  lines.push(
    `$response = Invoke-RestMethod -Uri '${psEscapeSingle(p.url)}' -Method ${p.method}${hdrArg}${bodyArg}`
  );
  lines.push("$response | ConvertTo-Json -Depth 10");
  return lines.join("\n");
}

export function genPythonRequests(p: PreparedRequest): string {
  const lines: string[] = ["import requests", ""];
  lines.push(`url = ${pyString(p.url)}`);
  if (p.headers.length > 0) {
    lines.push("headers = {");
    for (const h of p.headers) {
      lines.push(`    ${pyString(h.key)}: ${pyString(h.value)},`);
    }
    lines.push("}");
  }

  const args = [pyString(p.method), "url"];
  if (p.headers.length > 0) args.push("headers=headers");

  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("payload = {");
    for (const f of p.formFields) {
      lines.push(`    ${pyString(f.key)}: ${pyString(f.value)},`);
    }
    lines.push("}");
    args.push("data=payload");
  } else if (p.bodyMode === "json" || p.bodyMode === "graphql") {
    try {
      const parsed: unknown = JSON.parse(p.bodyText);
      lines.push(`payload = ${JSON.stringify(parsed, null, 4)}`);
      args.push("json=payload");
    } catch {
      lines.push(`payload = ${pyString(p.bodyText)}`);
      args.push("data=payload");
    }
  } else if (p.bodyMode === "raw" && p.bodyText.length > 0) {
    lines.push(`payload = ${pyString(p.bodyText)}`);
    args.push("data=payload");
  }

  lines.push("");
  lines.push(`response = requests.request(${args.join(", ")})`);
  lines.push("print(response.status_code)");
  lines.push("print(response.text)");
  return lines.join("\n");
}

export function genGoHttp(p: PreparedRequest): string {
  const hasBody = p.bodyMode !== "none" && p.bodyText.length > 0;
  const imports = ['"fmt"', '"io"', '"net/http"'];
  if (hasBody) imports.push('"strings"');

  const lines: string[] = [
    "package main",
    "",
    "import (",
    ...imports.map((im) => `\t${im}`),
    ")",
    "",
    "func main() {",
  ];

  if (hasBody) {
    lines.push(`\tpayload := strings.NewReader(${goString(p.bodyText)})`);
    lines.push(`\treq, err := http.NewRequest(${goString(p.method)}, ${goString(p.url)}, payload)`);
  } else {
    lines.push(`\treq, err := http.NewRequest(${goString(p.method)}, ${goString(p.url)}, nil)`);
  }
  lines.push("\tif err != nil {");
  lines.push("\t\tpanic(err)");
  lines.push("\t}");

  for (const h of p.headers) {
    lines.push(`\treq.Header.Add(${goString(h.key)}, ${goString(h.value)})`);
  }

  lines.push("\tres, err := http.DefaultClient.Do(req)");
  lines.push("\tif err != nil {");
  lines.push("\t\tpanic(err)");
  lines.push("\t}");
  lines.push("\tdefer res.Body.Close()");
  lines.push("\tbody, _ := io.ReadAll(res.Body)");
  lines.push("\tfmt.Println(res.StatusCode, string(body))");
  lines.push("}");
  return lines.join("\n");
}

export function genRustReqwest(p: PreparedRequest): string {
  const lines: string[] = [
    "#[tokio::main]",
    "async fn main() -> Result<(), Box<dyn std::error::Error>> {",
    "    let client = reqwest::Client::new();",
    `    let res = client`,
    `        .request(reqwest::Method::from_bytes(b${jsString(p.method)})?, ${jsString(p.url)})`,
  ];
  for (const h of p.headers) {
    lines.push(`        .header(${jsString(h.key)}, ${jsString(h.value)})`);
  }
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    const pairs = p.formFields
      .map((f) => `(${jsString(f.key)}, ${jsString(f.value)})`)
      .join(", ");
    lines.push(`        .form(&[${pairs}])`);
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`        .body(${jsString(p.bodyText)})`);
  }
  lines.push("        .send()");
  lines.push("        .await?;");
  lines.push('    println!("Status: {}", res.status());');
  lines.push('    println!("{}", res.text().await?);');
  lines.push("    Ok(())");
  lines.push("}");
  return lines.join("\n");
}

export function genJavaHttpClient(p: PreparedRequest): string {
  const hasBody = p.bodyMode !== "none" && p.bodyText.length > 0;
  const lines: string[] = [
    "import java.net.URI;",
    "import java.net.http.HttpClient;",
    "import java.net.http.HttpRequest;",
    "import java.net.http.HttpResponse;",
    "",
    "public class ApiRequest {",
    "    public static void main(String[] args) throws Exception {",
    "        HttpClient client = HttpClient.newHttpClient();",
    "        HttpRequest request = HttpRequest.newBuilder()",
    `            .uri(URI.create(${jsString(p.url)}))`,
  ];
  for (const h of p.headers) {
    lines.push(`            .header(${jsString(h.key)}, ${jsString(h.value)})`);
  }
  const publisher = hasBody
    ? `HttpRequest.BodyPublishers.ofString(${jsString(p.bodyText)})`
    : "HttpRequest.BodyPublishers.noBody()";
  lines.push(`            .method(${jsString(p.method)}, ${publisher})`);
  lines.push("            .build();");
  lines.push("");
  lines.push(
    "        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());"
  );
  lines.push("        System.out.println(response.statusCode());");
  lines.push("        System.out.println(response.body());");
  lines.push("    }");
  lines.push("}");
  return lines.join("\n");
}
