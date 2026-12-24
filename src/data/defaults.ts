import type {
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  HttpRequestSpec,
  MockRule,
} from "../types/api";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "light",
  locale: "en",
  workspacePath: "./apiforge-workspace",
  defaultTimeoutMs: 15000,
  followRedirects: true,
  proxyPort: 8899,
  mockPort: 9099,
  proxyExcludeHosts: ["fwpt.cn", "*.local"],
  autoCheckUpdates: true,
  telemetryEnabled: true,
};

export function createEmptyRequest(
  name = "New Request",
  defaults?: { defaultTimeoutMs?: number; followRedirects?: boolean }
): HttpRequestSpec {
  return {
    id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    method: "GET",
    url: "{{baseUrl}}/api/health",
    pathParams: [],
    params: [],
    headers: [{ key: "Accept", value: "application/json", enabled: true }],
    auth: { type: "none" },
    body: { mode: "none" },
    assertions: [],
    extractors: [],
    timeoutMs: defaults?.defaultTimeoutMs ?? 15000,
    followRedirects: defaults?.followRedirects ?? true,
    verifyTls: true,
    useCookieJar: true,
    description: "",
  };
}

export const DEFAULT_ENVIRONMENTS: EnvironmentsFile = {
  activeId: "dev",
  profiles: [
    {
      id: "dev",
      name: "Dev",
      variables: [
        { key: "baseUrl", value: "http://127.0.0.1:9099", secret: false, enabled: true },
        { key: "apiToken", value: "af-dev-demo-token", secret: true, enabled: true },
      ],
    },
    {
      id: "staging",
      name: "Staging",
      variables: [
        { key: "baseUrl", value: "https://staging.example.com", secret: false, enabled: true },
        { key: "apiToken", value: "", secret: true, enabled: true },
      ],
    },
    {
      id: "prod",
      name: "Prod",
      variables: [
        { key: "baseUrl", value: "https://api.example.com", secret: false, enabled: true },
        { key: "apiToken", value: "", secret: true, enabled: true },
      ],
    },
  ],
};

export const DEFAULT_COLLECTIONS: CollectionFile[] = [
  {
    id: "starter-api",
    name: "Starter API",
    fileName: "starter-api.yaml",
    description: "Git-friendly YAML collection for quick ApiForge verification.",
    requests: [
      {
        id: "req-health",
        name: "Health Check",
        method: "GET",
        url: "{{baseUrl}}/api/health",
        pathParams: [],
        params: [],
        headers: [{ key: "Accept", value: "application/json", enabled: true }],
        auth: { type: "none" },
        body: { mode: "none" },
        assertions: [
          { id: "a1", kind: "status_equals", target: "", expected: "200", enabled: true },
          { id: "a2", kind: "json_field_equals", target: "status", expected: "ok", enabled: true },
        ],
        extractors: [],
        timeoutMs: 15000,
        followRedirects: true,
        verifyTls: true,
        useCookieJar: true,
        description: "",
      },
      {
        id: "req-create-item",
        name: "Create Resource",
        method: "POST",
        url: "{{baseUrl}}/api/items",
        pathParams: [],
        params: [],
        headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
        auth: { type: "bearer", token: "{{apiToken}}" },
        body: { mode: "json", content: '{\n  "name": "prism-probe",\n  "active": true\n}' },
        assertions: [{ id: "a3", kind: "duration_lt", target: "", expected: "1000", enabled: true }],
        extractors: [],
        timeoutMs: 15000,
        followRedirects: true,
        verifyTls: true,
        useCookieJar: true,
        description: "",
      },
    ],
  },
];

export const DEFAULT_MOCK_RULES: MockRule[] = [
  {
    id: "mock-health",
    name: "Health Check",
    method: "GET",
    path: "/api/health",
    matchPrefix: false,
    status: 200,
    delayMs: 0,
    headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
    body: '{"status":"ok","service":"apiforge-mock","version":"0.2.4"}',
    enabled: true,
    hitCount: 0,
  },
  {
    id: "mock-items",
    name: "Create Resource",
    method: "POST",
    path: "/api/items",
    matchPrefix: true,
    status: 201,
    delayMs: 25,
    headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
    body: '{"created":true,"id":"item-001","engine":"apiforge"}',
    enabled: true,
    hitCount: 0,
  },
];
