import type { KeyValueItem } from "../types/api";

export interface StreamPreset {
  id: string;
  label: string;
  url: string;
  method: "GET" | "POST";
  headers: KeyValueItem[];
  body: string;
}

export const AI_SSE_PRESETS: StreamPreset[] = [
  {
    id: "openai",
    label: "OpenAI / DeepSeek",
    url: "https://api.openai.com/v1/chat/completions",
    method: "POST",
    headers: [
      { key: "Authorization", value: "Bearer {{apiToken}}", enabled: true },
      { key: "Content-Type", value: "application/json", enabled: true },
    ],
    body: JSON.stringify(
      {
        model: "gpt-4o-mini",
        stream: true,
        messages: [{ role: "user", content: "Explain HTTP/3 in 2 sentences." }],
      },
      null,
      2
    ),
  },
  {
    id: "anthropic",
    label: "Anthropic Messages",
    url: "https://api.anthropic.com/v1/messages",
    method: "POST",
    headers: [
      { key: "x-api-key", value: "{{anthropicKey}}", enabled: true },
      { key: "anthropic-version", value: "2023-06-01", enabled: true },
      { key: "Content-Type", value: "application/json", enabled: true },
    ],
    body: JSON.stringify(
      {
        model: "claude-3-5-sonnet-latest",
        max_tokens: 256,
        stream: true,
        messages: [{ role: "user", content: "Hello!" }],
      },
      null,
      2
    ),
  },
  {
    id: "ollama",
    label: "Ollama Local",
    url: "http://127.0.0.1:11434/v1/chat/completions",
    method: "POST",
    headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
    body: JSON.stringify(
      {
        model: "qwen2.5:7b",
        stream: true,
        messages: [{ role: "user", content: "Say hello." }],
      },
      null,
      2
    ),
  },
];

export const WS_PING_INTERVALS = [0, 15, 30, 60] as const;
export type WsPingIntervalSec = (typeof WS_PING_INTERVALS)[number];
