import type { StreamFrame } from "../types/api";

export interface AssembledAiStream {
  text: string;
  reasoning: string;
  chunkCount: number;
  done: boolean;
  model: string | null;
  usageSummary: string | null;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function extractUsage(obj: Record<string, unknown>): string | null {
  const usage = asObj(obj.usage) ?? asObj(obj.usageMetadata);
  if (!usage) return null;
  const prompt = usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount;
  const comp = usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount;
  const total = usage.total_tokens ?? usage.totalTokenCount;
  const parts: string[] = [];
  if (typeof prompt === "number") parts.push(`in:${prompt}`);
  if (typeof comp === "number") parts.push(`out:${comp}`);
  if (typeof total === "number") parts.push(`total:${total}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Assembles OpenAI, Anthropic, Gemini, and Ollama SSE/WS token frames into a single readable stream.
 * Accepts newest-first frames (as stored in StreamWorkbench) and processes chronologically.
 */
export function assembleAiStream(framesNewestFirst: StreamFrame[]): AssembledAiStream {
  let text = "";
  let reasoning = "";
  let chunkCount = 0;
  let done = false;
  let model: string | null = null;
  let usageSummary: string | null = null;

  for (let i = framesNewestFirst.length - 1; i >= 0; i--) {
    const frame = framesNewestFirst[i];
    if (!frame || frame.direction !== "in") continue;
    const raw = frame.payload.trim();
    if (!raw) continue;
    if (raw === "[DONE]") {
      done = true;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const obj = asObj(parsed);
    if (!obj) continue;

    if (typeof obj.model === "string" && obj.model) model = obj.model;
    const usage = extractUsage(obj);
    if (usage) usageSummary = usage;

    // 1. OpenAI / DeepSeek / Groq / vLLM chat completions chunk
    const choices = Array.isArray(obj.choices) ? obj.choices : null;
    const firstChoice = choices ? asObj(choices[0]) : null;
    if (firstChoice) {
      const delta = asObj(firstChoice.delta) ?? asObj(firstChoice.message);
      if (delta) {
        if (typeof delta.reasoning_content === "string") {
          reasoning += delta.reasoning_content;
          chunkCount += 1;
        }
        if (typeof delta.content === "string") {
          text += delta.content;
          chunkCount += 1;
        }
      } else if (typeof firstChoice.text === "string") {
        text += firstChoice.text;
        chunkCount += 1;
      }
      if (firstChoice.finish_reason !== null && firstChoice.finish_reason !== undefined) {
        done = true;
      }
      continue;
    }

    // 2. Anthropic Messages API SSE
    const deltaObj = asObj(obj.delta);
    if (deltaObj) {
      if (typeof deltaObj.thinking === "string") {
        reasoning += deltaObj.thinking;
        chunkCount += 1;
      }
      if (typeof deltaObj.text === "string") {
        text += deltaObj.text;
        chunkCount += 1;
      }
      continue;
    }
    if (obj.type === "message_stop") {
      done = true;
      continue;
    }

    // 3. Google Gemini generateContent stream
    const candidates = Array.isArray(obj.candidates) ? obj.candidates : null;
    const firstCand = candidates ? asObj(candidates[0]) : null;
    const contentObj = firstCand ? asObj(firstCand.content) : null;
    if (contentObj && Array.isArray(contentObj.parts)) {
      for (const p of contentObj.parts) {
        const part = asObj(p);
        if (part && typeof part.text === "string") {
          text += part.text;
          chunkCount += 1;
        }
      }
      continue;
    }

    // 4. Ollama chat / generate stream
    const msgObj = asObj(obj.message);
    if (msgObj && typeof msgObj.content === "string") {
      text += msgObj.content;
      chunkCount += 1;
    } else if (typeof obj.response === "string") {
      text += obj.response;
      chunkCount += 1;
    }
    if (obj.done === true) done = true;
  }

  return { text, reasoning, chunkCount, done, model, usageSummary };
}
