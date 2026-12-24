import type { PreparedRequest } from "./codeGeneratorTargets";

function sq(val: string): string {
  return `'${val.replace(/'/g, "'\\''")}'`;
}

function phpStr(val: string): string {
  return `'${val.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function csStr(val: string): string {
  return JSON.stringify(val);
}

function swiftStr(val: string): string {
  return JSON.stringify(val);
}

function dartStr(val: string): string {
  return JSON.stringify(val).replace(/\$/g, "\\$");
}

export function genPhpCurl(p: PreparedRequest): string {
  const lines: string[] = ["<?php", "$ch = curl_init();", "curl_setopt_array($ch, ["];
  lines.push(`  CURLOPT_URL => ${phpStr(p.url)},`);
  lines.push("  CURLOPT_RETURNTRANSFER => true,");
  lines.push(`  CURLOPT_CUSTOMREQUEST => ${phpStr(p.method)},`);
  if (!p.verifyTls) {
    lines.push("  CURLOPT_SSL_VERIFYPEER => false,");
  }
  if (p.headers.length > 0) {
    lines.push("  CURLOPT_HTTPHEADER => [");
    for (const h of p.headers) {
      lines.push(`    ${phpStr(`${h.key}: ${h.value}`)},`);
    }
    lines.push("  ],");
  }
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("  CURLOPT_POSTFIELDS => [");
    for (const f of p.multipartFields) {
      const val = f.fieldType === "file" ? `new CURLFile(${phpStr(f.value)})` : phpStr(f.value);
      lines.push(`    ${phpStr(f.key)} => ${val},`);
    }
    lines.push("  ],");
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`  CURLOPT_POSTFIELDS => ${phpStr(p.bodyText)},`);
  }
  lines.push("]);");
  lines.push("$response = curl_exec($ch);");
  lines.push("$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);");
  lines.push("curl_close($ch);");
  lines.push('echo $status . "\\n" . $response;');
  return lines.join("\n");
}

export function genCSharpHttpClient(p: PreparedRequest): string {
  const lines: string[] = [
    "using System.Net.Http;",
    "using System.Text;",
    "",
    "using var client = new HttpClient();",
    `using var request = new HttpRequestMessage(new HttpMethod(${csStr(p.method)}), ${csStr(p.url)});`,
  ];
  let contentType = "application/json";
  for (const h of p.headers) {
    if (h.key.toLowerCase() === "content-type") {
      contentType = h.value;
      continue;
    }
    lines.push(`request.Headers.TryAddWithoutValidation(${csStr(h.key)}, ${csStr(h.value)});`);
  }
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("var content = new MultipartFormDataContent();");
    for (const f of p.multipartFields) {
      if (f.fieldType === "file") {
        lines.push(
          `content.Add(new StreamContent(File.OpenRead(${csStr(f.value)})), ${csStr(f.key)}, Path.GetFileName(${csStr(f.value)}));`
        );
      } else {
        lines.push(`content.Add(new StringContent(${csStr(f.value)}), ${csStr(f.key)});`);
      }
    }
    lines.push("request.Content = content;");
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("request.Content = new FormUrlEncodedContent(new Dictionary<string, string> {");
    for (const f of p.formFields) {
      lines.push(`  [${csStr(f.key)}] = ${csStr(f.value)},`);
    }
    lines.push("});");
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`request.Content = new StringContent(${csStr(p.bodyText)}, Encoding.UTF8, ${csStr(contentType)});`);
  }
  lines.push("using var response = await client.SendAsync(request);");
  lines.push("Console.WriteLine((int)response.StatusCode);");
  lines.push("Console.WriteLine(await response.Content.ReadAsStringAsync());");
  return lines.join("\n");
}

export function genDartHttp(p: PreparedRequest): string {
  const lines: string[] = [
    "import 'package:http/http.dart' as http;",
    "",
    "Future<void> main() async {",
    `  final uri = Uri.parse(${dartStr(p.url)});`,
  ];
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push(`  final req = http.MultipartRequest(${dartStr(p.method)}, uri);`);
    for (const h of p.headers) {
      lines.push(`  req.headers[${dartStr(h.key)}] = ${dartStr(h.value)};`);
    }
    for (const f of p.multipartFields) {
      if (f.fieldType === "file") {
        lines.push(`  req.files.add(await http.MultipartFile.fromPath(${dartStr(f.key)}, ${dartStr(f.value)}));`);
      } else {
        lines.push(`  req.fields[${dartStr(f.key)}] = ${dartStr(f.value)};`);
      }
    }
    lines.push("  final streamed = await req.send();");
    lines.push("  print(streamed.statusCode);");
    lines.push("  print(await streamed.stream.bytesToString());");
  } else {
    lines.push(`  final req = http.Request(${dartStr(p.method)}, uri);`);
    for (const h of p.headers) {
      lines.push(`  req.headers[${dartStr(h.key)}] = ${dartStr(h.value)};`);
    }
    if (p.bodyMode === "form" && p.formFields.length > 0) {
      lines.push("  req.bodyFields = {");
      for (const f of p.formFields) {
        lines.push(`    ${dartStr(f.key)}: ${dartStr(f.value)},`);
      }
      lines.push("  };");
    } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
      lines.push(`  req.body = ${dartStr(p.bodyText)};`);
    }
    lines.push("  final streamed = await req.send();");
    lines.push("  print(streamed.statusCode);");
    lines.push("  print(await streamed.stream.bytesToString());");
  }
  lines.push("}");
  return lines.join("\n");
}

export function genSwiftUrlSession(p: PreparedRequest): string {
  const lines: string[] = [
    "import Foundation",
    "",
    `var request = URLRequest(url: URL(string: ${swiftStr(p.url)})!)`,
    `request.httpMethod = ${swiftStr(p.method)}`,
  ];
  for (const h of p.headers) {
    lines.push(`request.setValue(${swiftStr(h.value)}, forHTTPHeaderField: ${swiftStr(h.key)})`);
  }
  if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`request.httpBody = ${swiftStr(p.bodyText)}.data(using: .utf8)`);
  }
  lines.push("let (data, response) = try await URLSession.shared.data(for: request)");
  lines.push("if let http = response as? HTTPURLResponse { print(http.statusCode) }");
  lines.push('print(String(data: data, encoding: .utf8) ?? "")');
  return lines.join("\n");
}

export function genHttpie(p: PreparedRequest): string {
  const parts: string[] = ["http"];
  if (!p.verifyTls) parts.push("--verify=no");
  if (p.bodyMode === "form" || p.bodyMode === "multipart") parts.push("--form");
  parts.push(p.method, sq(p.url));
  for (const h of p.headers) {
    if (p.basicCurlUser !== null && h.key.toLowerCase() === "authorization") continue;
    parts.push(sq(`${h.key}:${h.value}`));
  }
  if (p.basicCurlUser !== null) {
    parts.push("--auth", sq(p.basicCurlUser));
  }
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    for (const f of p.multipartFields) {
      parts.push(sq(f.fieldType === "file" ? `${f.key}@${f.value}` : `${f.key}=${f.value}`));
    }
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
    for (const f of p.formFields) {
      parts.push(sq(`${f.key}=${f.value}`));
    }
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    return `echo ${sq(p.bodyText)} | ${parts.join(" \\\n  ")}`;
  }
  return parts.join(" \\\n  ");
}
