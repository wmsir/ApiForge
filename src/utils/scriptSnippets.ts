export interface ScriptSnippet {
  id: string;
  phase: "pre" | "post";
  labelEn: string;
  labelZh: string;
  code: string;
}

export const SCRIPT_SNIPPETS: ScriptSnippet[] = [
  {
    id: "pre-timestamp",
    phase: "pre",
    labelEn: "Set X-Timestamp & X-Request-Id header",
    labelZh: "注入时间戳与请求追踪 ID 请求头",
    code: [
      'const ts = String(Date.now());',
      'const reqId = pm.variables.replaceIn("{{$uuid}}");',
      'pm.request.headers.upsert("X-Timestamp", ts);',
      'pm.request.headers.upsert("X-Request-Id", reqId);',
      'console.log("Prepared trace:", reqId);',
    ].join("\n"),
  },
  {
    id: "pre-set-env",
    phase: "pre",
    labelEn: "Set an environment variable",
    labelZh: "动态写入环境变量",
    code: 'pm.environment.set("nonce", pm.variables.replaceIn("{{$randomHex}}"));',
  },
  {
    id: "pre-set-global",
    phase: "pre",
    labelEn: "Set a global variable",
    labelZh: "写入全局变量",
    code: 'pm.globals.set("clientVersion", "0.2.5");',
  },
  {
    id: "post-status-200",
    phase: "post",
    labelEn: "Status code is 200",
    labelZh: "断言状态码为 200",
    code: 'pm.test("Status code is 200", () => {\n  pm.response.to.have.status(200);\n});',
  },
  {
    id: "post-fast",
    phase: "post",
    labelEn: "Response time < 500ms",
    labelZh: "断言响应耗时小于 500ms",
    code: 'pm.test("Response time < 500ms", () => {\n  pm.expect(pm.response.responseTime).to.be.below(500);\n});',
  },
  {
    id: "post-json-check",
    phase: "post",
    labelEn: "Check JSON property value",
    labelZh: "断言 JSON 字段值",
    code: [
      'pm.test("JSON status is ok", () => {',
      '  const data = pm.response.json();',
      '  pm.expect(data).to.have.property("status", "ok");',
      '});',
    ].join("\n"),
  },
  {
    id: "post-save-token",
    phase: "post",
    labelEn: "Extract token to Environment",
    labelZh: "提取令牌写入当前环境",
    code: [
      'const body = pm.response.json();',
      'const token = body?.data?.token ?? body?.token;',
      'if (token) {',
      '  pm.environment.set("apiToken", token);',
      '  console.log("Updated apiToken");',
      '}',
    ].join("\n"),
  },
  {
    id: "post-array-nonempty",
    phase: "post",
    labelEn: "Verify list is non-empty array",
    labelZh: "校验返回数组非空",
    code: [
      'pm.test("Items array is non-empty", () => {',
      '  const body = pm.response.json();',
      '  const list = Array.isArray(body) ? body : body.items;',
      '  pm.expect(list).to.be.an("array").and.not.be.empty;',
      '});',
    ].join("\n"),
  },
];
