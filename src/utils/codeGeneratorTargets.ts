import type { KeyValueItem, MultipartField } from "../types/api";

export interface PreparedRequest {
  method: string;
  url: string;
  headers: KeyValueItem[];
  basicCurlUser: string | null;
  awsSigV4Curl?: { region: string; service: string; accessKey: string; secretKey: string } | null;
  bodyMode: "none" | "json" | "raw" | "form" | "multipart" | "graphql";
  bodyText: string;
  formFields: KeyValueItem[];
  multipartFields: MultipartField[];
  verifyTls: boolean;
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export function genCurlSnippet(p: PreparedRequest): string {
  const kFlag = p.verifyTls ? "" : " -k";
  const firstLine =
    p.method !== "GET"
      ? `curl${kFlag} -X ${p.method} ${shellQuote(p.url)}`
      : `curl${kFlag} ${shellQuote(p.url)}`;
  const lines: string[] = [firstLine];

  for (const h of p.headers) {
    if (p.basicCurlUser !== null && h.key.toLowerCase() === "authorization") continue;
    lines.push(`-H ${shellQuote(`${h.key}: ${h.value}`)}`);
  }
  if (p.basicCurlUser !== null) lines.push(`-u ${shellQuote(p.basicCurlUser)}`);
  if (p.awsSigV4Curl) {
    lines.push(`--aws-sigv4 ${shellQuote(`aws:amz:${p.awsSigV4Curl.region}:${p.awsSigV4Curl.service}`)}`);
    lines.push(`--user ${shellQuote(`${p.awsSigV4Curl.accessKey}:${p.awsSigV4Curl.secretKey}`)}`);
  }
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    for (const f of p.multipartFields) {
      const val = f.fieldType === "file" ? `@${f.value}` : f.value;
      const typeSuffix = f.contentType.trim() ? `;type=${f.contentType.trim()}` : "";
      lines.push(`-F ${shellQuote(`${f.key}=${val}${typeSuffix}`)}`);
    }
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
    for (const f of p.formFields) lines.push(`--data-urlencode ${shellQuote(`${f.key}=${f.value}`)}`);
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`--data-raw ${shellQuote(p.bodyText)}`);
  }
  return lines.join(" \\\n  ");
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
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("$form = @{");
    for (const f of p.multipartFields) {
      const valExpr =
        f.fieldType === "file"
          ? `Get-Item -Path '${psEscapeSingle(f.value)}'`
          : `'${psEscapeSingle(f.value)}'`;
      lines.push(`  '${psEscapeSingle(f.key)}' = ${valExpr}`);
    }
    lines.push("}");
    bodyArg = " -Form $form";
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("$body = @{");
    for (const f of p.formFields) {
      lines.push(`  '${psEscapeSingle(f.key)}' = '${psEscapeSingle(f.value)}'`);
    }
    lines.push("}");
    bodyArg = " -Body $body";
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    if (/(?:^|[\r\n])'@/.test(p.bodyText) || p.bodyText.includes("'@")) {
      lines.push(`$body = '${psEscapeSingle(p.bodyText)}'`);
    } else {
      lines.push(`$body = @'\n${p.bodyText}\n'@`);
    }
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

  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    const textFields = p.multipartFields.filter((f) => f.fieldType !== "file");
    const fileFields = p.multipartFields.filter((f) => f.fieldType === "file");
    if (textFields.length > 0) {
      lines.push("payload = {");
      for (const f of textFields) lines.push(`    ${pyString(f.key)}: ${pyString(f.value)},`);
      lines.push("}");
      args.push("data=payload");
    }
    if (fileFields.length > 0) {
      lines.push("files = {");
      for (const f of fileFields) lines.push(`    ${pyString(f.key)}: open(${pyString(f.value)}, "rb"),`);
      lines.push("}");
      args.push("files=files");
    }
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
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
  const isMp = p.bodyMode === "multipart" && p.multipartFields.length > 0;
  const hasBody = !isMp && p.bodyMode !== "none" && p.bodyText.length > 0;
  const imports = isMp
    ? ['"bytes"', '"fmt"', '"io"', '"mime/multipart"', '"net/http"', '"os"']
    : ['"fmt"', '"io"', '"net/http"', ...(hasBody ? ['"strings"'] : [])];

  const lines: string[] = [
    "package main",
    "",
    "import (",
    ...imports.map((im) => `\t${im}`),
    ")",
    "",
    "func main() {",
  ];

  if (isMp) {
    lines.push("\tvar body bytes.Buffer");
    lines.push("\tw := multipart.NewWriter(&body)");
    for (const f of p.multipartFields) {
      if (f.fieldType === "file") {
        lines.push(`\tfile, _ := os.Open(${goString(f.value)})`);
        lines.push("\tdefer file.Close()");
        lines.push(`\tpart, _ := w.CreateFormFile(${goString(f.key)}, ${goString(f.value)})`);
        lines.push("\t_, _ = io.Copy(part, file)");
      } else {
        lines.push(`\t_ = w.WriteField(${goString(f.key)}, ${goString(f.value)})`);
      }
    }
    lines.push("\t_ = w.Close()");
    lines.push(`\treq, err := http.NewRequest(${goString(p.method)}, ${goString(p.url)}, &body)`);
  } else if (hasBody) {
    lines.push(`\tpayload := strings.NewReader(${goString(p.bodyText)})`);
    lines.push(`\treq, err := http.NewRequest(${goString(p.method)}, ${goString(p.url)}, payload)`);
  } else {
    lines.push(`\treq, err := http.NewRequest(${goString(p.method)}, ${goString(p.url)}, nil)`);
  }
  lines.push("\tif err != nil {");
  lines.push("\t\tpanic(err)");
  lines.push("\t}");
  if (isMp) lines.push('\treq.Header.Set("Content-Type", w.FormDataContentType())');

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
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("        .multipart(");
    lines.push("            reqwest::multipart::Form::new()");
    for (const f of p.multipartFields) {
      if (f.fieldType === "file") {
        lines.push(`                .file(${jsString(f.key)}, ${jsString(f.value)}).await?`);
      } else {
        lines.push(`                .text(${jsString(f.key)}, ${jsString(f.value)})`);
      }
    }
    lines.push("        )");
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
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
  const isMp = p.bodyMode === "multipart" && p.multipartFields.length > 0;
  const hasBody = !isMp && p.bodyMode !== "none" && p.bodyText.length > 0;
  const lines: string[] = [
    "import java.net.URI;",
    "import java.net.http.HttpClient;",
    "import java.net.http.HttpRequest;",
    "import java.net.http.HttpResponse;",
    "",
    "public class ApiRequest {",
    "    public static void main(String[] args) throws Exception {",
    "        HttpClient client = HttpClient.newHttpClient();",
  ];
  if (isMp) {
    lines.push('        String boundary = "----ApiForgeBoundary";');
    lines.push("        StringBuilder mp = new StringBuilder();");
    for (const f of p.multipartFields) {
      const val = f.fieldType === "file" ? `<file:${f.value}>` : f.value;
      lines.push(
        `        mp.append("--").append(boundary).append("\\r\\nContent-Disposition: form-data; name=\\"${f.key.replace(/"/g, '\\"')}\\"\\r\\n\\r\\n").append(${jsString(val)}).append("\\r\\n");`
      );
    }
    lines.push('        mp.append("--").append(boundary).append("--\\r\\n");');
  }
  lines.push("        HttpRequest request = HttpRequest.newBuilder()");
  lines.push(`            .uri(URI.create(${jsString(p.url)}))`);
  if (isMp) {
    lines.push('            .header("Content-Type", "multipart/form-data; boundary=" + boundary)');
  }
  for (const h of p.headers) {
    lines.push(`            .header(${jsString(h.key)}, ${jsString(h.value)})`);
  }
  const publisher = isMp
    ? "HttpRequest.BodyPublishers.ofString(mp.toString())"
    : hasBody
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
