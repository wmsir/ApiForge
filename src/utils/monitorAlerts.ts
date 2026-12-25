import { sendHttpRequest } from "../services/tauriBridge";
import type { HttpRequestSpec } from "../types/api";

type WebhookProvider = "feishu" | "dingtalk" | "slack" | "wecom" | "generic";

function detectWebhookProvider(webhookUrl: string): WebhookProvider {
  let host = "";
  try {
    host = new URL(webhookUrl.trim()).hostname.toLowerCase();
  } catch {
    return "generic";
  }
  if (host === "open.feishu.cn" || host.endsWith(".feishu.cn") || host === "open.larksuite.com" || host.endsWith(".larksuite.com")) {
    return "feishu";
  }
  if (host === "oapi.dingtalk.com" || host.endsWith(".dingtalk.com")) return "dingtalk";
  if (host === "hooks.slack.com" || host.endsWith(".slack.com")) return "slack";
  if (host === "qyapi.weixin.qq.com") return "wecom";
  return "generic";
}

export function buildWebhookAlertPayload(
  webhookUrl: string,
  monitorName: string,
  collectionName: string,
  failedCount: number,
  totalCount: number,
  errorSummary: string
): { body: string; contentType: string } {
  const provider = detectWebhookProvider(webhookUrl);
  const title = `[ApiForge Alert] ${monitorName}`;
  const detail = errorSummary.trim() || "One or more monitor checks failed";
  const timestamp = new Date().toISOString();
  const ratio = `${failedCount}/${totalCount}`;

  if (provider === "feishu") {
    return {
      contentType: "application/json",
      body: JSON.stringify({
        msg_type: "text",
        content: { text: `${title}\nCollection: ${collectionName}\nFailed: ${ratio}\nError: ${detail}\nTime: ${timestamp}` },
      }),
    };
  }
  if (provider === "dingtalk") {
    return {
      contentType: "application/json",
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: {
          title,
          text: `### ${title}\n- **Collection**: ${collectionName}\n- **Failed**: ${ratio}\n- **Error**: ${detail}\n- **Time**: ${timestamp}`,
        },
      }),
    };
  }
  if (provider === "slack") {
    return {
      contentType: "application/json",
      body: JSON.stringify({
        text: `${title} — ${collectionName} (${ratio} failed): ${detail}`,
        blocks: [
          { type: "header", text: { type: "plain_text", text: title.slice(0, 150) } },
          { type: "section", text: { type: "mrkdwn", text: `*Collection:* ${collectionName}\n*Failed:* ${ratio}\n*Error:* \`${detail}\`\n*Time:* ${timestamp}` } },
        ],
      }),
    };
  }
  if (provider === "wecom") {
    return {
      contentType: "application/json",
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: {
          content: `### ${title}\n> **Collection**: ${collectionName}\n> **Failed**: <font color="warning">${ratio}</font>\n> **Error**: ${detail}\n> **Time**: ${timestamp}`,
        },
      }),
    };
  }
  return {
    contentType: "application/json",
    body: JSON.stringify({
      event: "monitor.alert",
      source: "ApiForge",
      monitorName,
      collectionName,
      failedCount,
      totalCount,
      errorSummary: detail,
      timestamp,
    }),
  };
}

export async function dispatchMonitorWebhook(
  webhookUrl: string,
  monitorName: string,
  collectionName: string,
  failedCount: number,
  totalCount: number,
  errorSummary: string
): Promise<void> {
  const cleanUrl = webhookUrl.trim();
  if (!cleanUrl) return;
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error("Webhook URL must start with http:// or https://");
  }
  const { body, contentType } = buildWebhookAlertPayload(
    cleanUrl,
    monitorName,
    collectionName,
    failedCount,
    totalCount,
    errorSummary
  );
  const spec: HttpRequestSpec = {
    id: `monitor-webhook-${Date.now().toString(36)}`,
    name: `Monitor Alert: ${monitorName}`,
    method: "POST",
    url: cleanUrl,
    params: [],
    headers: [{ key: "Content-Type", value: contentType, enabled: true }],
    auth: { type: "none" },
    body: { mode: "raw", content: body, content_type: contentType },
    assertions: [],
    timeoutMs: 10_000,
    followRedirects: true,
    verifyTls: true,
    useCookieJar: false,
  };
  const resp = await sendHttpRequest(spec, []);
  if (resp.status >= 400) {
    throw new Error(`Webhook responded with HTTP ${resp.status} ${resp.statusText}`.trim());
  }
}
