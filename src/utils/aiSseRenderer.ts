import type { AiSseAggregatedState, AiSseProvider, AiSseToolCall, AiSseUsage } from "../types/v080";

interface SseEventRecord { event: string; data: string; }

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function parseSseRecords(rawBody: string): SseEventRecord[] {
  const records: SseEventRecord[] = [];
  const normalized = rawBody.replace(/\r\n/g, "\n").trim();
  if (!normalized) return records;

  if (!/(?:^|\n)data\s*:/i.test(normalized)) {
    for (const line of normalized.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("{")) records.push({ event: "", data: trimmed });
    }
    return records;
  }

  let currentEvent = "";
  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length > 0) {
      records.push({ event: currentEvent, data: dataLines.join("\n").trim() });
      dataLines = [];
    }
    currentEvent = "";
  };

  for (const line of normalized.split("\n")) {
    if (line.trim() === "") { flush(); continue; }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = (colon >= 0 ? line.slice(0, colon) : line).trim().toLowerCase();
    let val = colon >= 0 ? line.slice(colon + 1) : "";
    if (val.startsWith(" ")) val = val.slice(1);
    if (field === "event") { if (dataLines.length > 0) flush(); currentEvent = val.trim(); }
    else if (field === "data") dataLines.push(val);
  }
  flush();
  return records;
}

function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of trimmed) {
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0xac00 && cp <= 0xd7af)) cjk += 1;
    else other += 1;
  }
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}

function mergeUsage(target: AiSseUsage | null, raw: Record<string, unknown> | null): AiSseUsage | null {
  if (!raw) return target;
  const next: AiSseUsage = target ? { ...target } : {};
  const details = asRecord(raw.completion_tokens_details) ?? asRecord(raw.output_tokens_details);
  const prompt = raw.prompt_tokens ?? raw.input_tokens ?? raw.promptTokenCount;
  const completion = raw.completion_tokens ?? raw.output_tokens ?? raw.candidatesTokenCount;
  const total = raw.total_tokens ?? raw.totalTokenCount;
  const reasoning = details?.reasoning_tokens ?? raw.thoughtsTokenCount;
  if (typeof prompt === "number") next.promptTokens = prompt;
  if (typeof completion === "number") next.completionTokens = completion;
  if (typeof total === "number") next.totalTokens = total;
  if (typeof reasoning === "number") next.reasoningTokens = reasoning;
  return Object.keys(next).length > 0 ? next : target;
}

function upsertToolCall(
  map: Map<string, AiSseToolCall>,
  key: string,
  patch: { id?: string; name?: string; argsChunk?: string; index?: number }
): void {
  const existing = map.get(key) ?? {
    id: patch.id || key, name: patch.name || "", argumentsText: "", index: patch.index,
  };
  if (patch.id) existing.id = patch.id;
  if (patch.name) existing.name = patch.name;
  if (patch.argsChunk) existing.argumentsText += patch.argsChunk;
  if (patch.index !== undefined) existing.index = patch.index;
  map.set(key, existing);
}

const ANTHROPIC_TYPES = new Set([
  "message_start", "content_block_start", "content_block_delta",
  "content_block_stop", "message_delta", "message_stop",
]);

export function aggregateAiSseStream(rawBody: string, durationMs?: number): AiSseAggregatedState {
  const records = parseSseRecords(rawBody);
  let provider: AiSseProvider = "unknown";
  let model: string | null = null;
  let contentMarkdown = "";
  let reasoningText = "";
  let chunkCount = 0;
  let finishReason: string | null = null;
  let usage: AiSseUsage | null = null;
  let done = false;
  const toolMap = new Map<string, AiSseToolCall>();
  const mcpNotifications: Array<{ method: string; params?: unknown }> = [];

  for (const rec of records) {
    if (!rec.data) continue;
    if (rec.data === "[DONE]") { done = true; continue; }
    let parsed: unknown;
    try { parsed = JSON.parse(rec.data); } catch { continue; }
    const obj = asRecord(parsed);
    if (!obj) continue;

    if (typeof obj.model === "string" && obj.model) model = obj.model;
    if (typeof obj.modelVersion === "string" && obj.modelVersion) model = obj.modelVersion;
    usage = mergeUsage(usage, asRecord(obj.usage) ?? asRecord(obj.usageMetadata));

    // 1. MCP Streamable HTTP (JSON-RPC 2.0)
    if (obj.jsonrpc === "2.0") {
      provider = "mcp";
      const method = typeof obj.method === "string" ? obj.method : "";
      const params = asRecord(obj.params);
      if (method) {
        mcpNotifications.push({ method, params: obj.params });
        chunkCount += 1;
        if (params && typeof params.data === "string") contentMarkdown += `${params.data}\n`;
        else if (params && typeof params.message === "string") reasoningText += `${params.message}\n`;
        else if (method === "tools/call" && params && typeof params.name === "string") {
          upsertToolCall(toolMap, `mcp-${toolMap.size}`, {
            id: typeof obj.id === "string" || typeof obj.id === "number" ? String(obj.id) : `mcp-${toolMap.size}`,
            name: params.name,
            argsChunk: params.arguments ? JSON.stringify(params.arguments) : "{}",
          });
        }
      }
      const result = asRecord(obj.result);
      if (result) {
        done = true;
        finishReason = finishReason ?? "ok";
        if (Array.isArray(result.content)) {
          for (const item of result.content) {
            const block = asRecord(item);
            if (block && typeof block.text === "string") { contentMarkdown += block.text; chunkCount += 1; }
          }
        } else if (!contentMarkdown) {
          contentMarkdown += JSON.stringify(result, null, 2);
          chunkCount += 1;
        }
      }
      const errObj = asRecord(obj.error);
      if (errObj) {
        done = true;
        finishReason = "error";
        if (typeof errObj.message === "string") contentMarkdown += `Error: ${errObj.message}`;
      }
      continue;
    }

    // 2. OpenAI Responses API
    const evType = typeof obj.type === "string" ? obj.type : rec.event;
    if (evType.startsWith("response.")) {
      provider = "openai_responses";
      if (evType === "response.output_text.delta" && typeof obj.delta === "string") {
        contentMarkdown += obj.delta; chunkCount += 1;
      } else if (
        (evType === "response.reasoning_summary_text.delta" || evType === "response.reasoning.delta") &&
        typeof obj.delta === "string"
      ) {
        reasoningText += obj.delta; chunkCount += 1;
      } else if (evType === "response.output_item.added") {
        const item = asRecord(obj.item);
        if (item && item.type === "function_call") {
          const idx = typeof obj.output_index === "number" ? obj.output_index : toolMap.size;
          const id = typeof item.call_id === "string" ? item.call_id : typeof item.id === "string" ? item.id : `call_${idx}`;
          upsertToolCall(toolMap, `resp-${idx}`, {
            id, name: typeof item.name === "string" ? item.name : "",
            argsChunk: typeof item.arguments === "string" ? item.arguments : "", index: idx,
          });
        }
      } else if (evType === "response.function_call_arguments.delta" && typeof obj.delta === "string") {
        const idx = typeof obj.output_index === "number" ? obj.output_index : 0;
        upsertToolCall(toolMap, `resp-${idx}`, { argsChunk: obj.delta, index: idx });
        chunkCount += 1;
      } else if (evType === "response.completed" || evType === "response.done") {
        done = true;
        const resp = asRecord(obj.response);
        if (resp) {
          if (typeof resp.model === "string") model = resp.model;
          if (typeof resp.status === "string") finishReason = resp.status;
          usage = mergeUsage(usage, asRecord(resp.usage));
        }
        finishReason = finishReason ?? "completed";
      }
      continue;
    }

    // 3. Anthropic Claude Messages SSE
    if (ANTHROPIC_TYPES.has(evType)) {
      provider = "anthropic";
      if (evType === "message_start") {
        const msg = asRecord(obj.message);
        if (msg) {
          if (typeof msg.model === "string") model = msg.model;
          usage = mergeUsage(usage, asRecord(msg.usage));
        }
      } else if (evType === "content_block_start") {
        const block = asRecord(obj.content_block);
        const idx = typeof obj.index === "number" ? obj.index : toolMap.size;
        if (block && block.type === "tool_use") {
          upsertToolCall(toolMap, `anth-${idx}`, {
            id: typeof block.id === "string" ? block.id : `toolu_${idx}`,
            name: typeof block.name === "string" ? block.name : "", index: idx,
          });
        }
      } else if (evType === "content_block_delta") {
        const delta = asRecord(obj.delta);
        const idx = typeof obj.index === "number" ? obj.index : 0;
        if (delta) {
          if (typeof delta.text === "string") { contentMarkdown += delta.text; chunkCount += 1; }
          else if (typeof delta.thinking === "string") { reasoningText += delta.thinking; chunkCount += 1; }
          else if (typeof delta.partial_json === "string") {
            upsertToolCall(toolMap, `anth-${idx}`, { argsChunk: delta.partial_json, index: idx });
            chunkCount += 1;
          }
        }
      } else if (evType === "message_delta") {
        const delta = asRecord(obj.delta);
        if (delta && typeof delta.stop_reason === "string") finishReason = delta.stop_reason;
      } else if (evType === "message_stop") {
        done = true;
      }
      continue;
    }

    // 4. Google Gemini generateContent SSE
    if (Array.isArray(obj.candidates)) {
      provider = "gemini";
      const cand = asRecord(obj.candidates[0]);
      const content = cand ? asRecord(cand.content) : null;
      if (content && Array.isArray(content.parts)) {
        for (const p of content.parts) {
          const part = asRecord(p);
          if (!part) continue;
          if (typeof part.text === "string") {
            if (part.thought === true) reasoningText += part.text;
            else contentMarkdown += part.text;
            chunkCount += 1;
          }
          const fnCall = asRecord(part.functionCall);
          if (fnCall && typeof fnCall.name === "string") {
            const idx = toolMap.size;
            upsertToolCall(toolMap, `gem-${idx}`, {
              id: `gemini_call_${idx}`, name: fnCall.name,
              argsChunk: fnCall.args !== undefined ? JSON.stringify(fnCall.args) : "{}", index: idx,
            });
            chunkCount += 1;
          }
        }
      }
      if (cand && typeof cand.finishReason === "string" && cand.finishReason) {
        finishReason = cand.finishReason; done = true;
      }
      continue;
    }

    // 5. OpenAI Chat Completions & DeepSeek Reasoning
    if (Array.isArray(obj.choices)) {
      const choice = asRecord(obj.choices[0]);
      const delta = choice ? asRecord(choice.delta) ?? asRecord(choice.message) : null;
      const isDeepSeek =
        (typeof model === "string" && model.toLowerCase().includes("deepseek")) ||
        Boolean(delta && typeof delta.reasoning_content === "string");
      if (isDeepSeek) provider = "deepseek";
      else if (provider === "unknown") provider = "openai";

      if (delta) {
        if (typeof delta.reasoning_content === "string") { reasoningText += delta.reasoning_content; chunkCount += 1; }
        if (typeof delta.content === "string") { contentMarkdown += delta.content; chunkCount += 1; }
        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls) {
            const tc = asRecord(rawTc);
            if (!tc) continue;
            const idx = typeof tc.index === "number" ? tc.index : 0;
            const fn = asRecord(tc.function);
            upsertToolCall(toolMap, `oai-${idx}`, {
              id: typeof tc.id === "string" ? tc.id : undefined,
              name: fn && typeof fn.name === "string" ? fn.name : undefined,
              argsChunk: fn && typeof fn.arguments === "string" ? fn.arguments : undefined, index: idx,
            });
            chunkCount += 1;
          }
        }
      }
      if (choice && typeof choice.finish_reason === "string" && choice.finish_reason) {
        finishReason = choice.finish_reason; done = true;
      }
    }
  }

  const toolCalls: AiSseToolCall[] = Array.from(toolMap.values()).map((tc) => {
    if (!tc.argumentsText.trim()) return tc;
    try { return { ...tc, parsedArguments: JSON.parse(tc.argumentsText) as unknown }; }
    catch { return tc; }
  });

  const combined = `${contentMarkdown}${reasoningText}${toolCalls.map((t) => t.argumentsText).join("")}`;
  const estimatedTokens = usage?.completionTokens && usage.completionTokens > 0
    ? usage.completionTokens : estimateTokenCount(combined);
  const validMs = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0;
  const tokensPerSec = validMs && estimatedTokens > 0 ? Number(((estimatedTokens / durationMs) * 1000).toFixed(1)) : null;
  const ttftMs = validMs && chunkCount > 0 ? Math.max(1, Math.round(durationMs / Math.max(chunkCount + 1, 2))) : null;

  return {
    provider, model, contentMarkdown, reasoningText, toolCalls, chunkCount, estimatedTokens,
    tokensPerSec, ttftMs, finishReason, usage, done, rawEventCount: records.length,
    ...(mcpNotifications.length > 0 ? { mcpNotifications } : {}),
  };
}

export function isAiSseResponse(contentType: string, body: string): boolean {
  const ct = (contentType || "").toLowerCase();
  const trimmed = (body || "").trim();
  if (!trimmed) return false;
  if (!/(?:^|\n)data\s*:/i.test(trimmed) && !ct.includes("text/event-stream") && !ct.includes("ndjson")) {
    return false;
  }
  return aggregateAiSseStream(trimmed).provider !== "unknown";
}
