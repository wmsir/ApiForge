import type { ProxyTrafficEntry } from "../types/api";

function parseQueryString(rawUrl: string): { name: string; value: string }[] {
  try {
    const u = new URL(rawUrl);
    const out: { name: string; value: string }[] = [];
    u.searchParams.forEach((value, name) => out.push({ name, value }));
    return out;
  } catch {
    return [];
  }
}

export function exportProxyEntriesToHar(
  entries: ProxyTrafficEntry[],
  appVersion = "0.2.9"
): string {
  const harEntries = entries.map((e) => {
    const reqCt =
      e.requestHeaders.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "text/plain";
    const resCt =
      e.responseHeaders.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "text/plain";
    return {
      startedDateTime: new Date(e.timestampMs || Date.now()).toISOString(),
      time: e.durationMs,
      request: {
        method: e.method,
        url: e.url,
        httpVersion: "HTTP/1.1",
        cookies: [],
        headers: e.requestHeaders.map((h) => ({ name: h.key, value: h.value })),
        queryString: parseQueryString(e.url),
        postData: e.requestBodyPreview
          ? { mimeType: reqCt, text: e.requestBodyPreview }
          : undefined,
        headersSize: -1,
        bodySize: e.requestBodyPreview ? new TextEncoder().encode(e.requestBodyPreview).length : 0,
      },
      response: {
        status: e.status,
        statusText: "",
        httpVersion: "HTTP/1.1",
        cookies: [],
        headers: e.responseHeaders.map((h) => ({ name: h.key, value: h.value })),
        content: {
          size: e.sizeBytes,
          mimeType: resCt,
          text: e.responseBodyPreview,
        },
        redirectURL: "",
        headersSize: -1,
        bodySize: e.sizeBytes,
      },
      cache: {},
      timings: { send: 0, wait: e.durationMs, receive: 0 },
    };
  });

  const har = {
    log: {
      version: "1.2",
      creator: { name: "ApiForge", version: appVersion },
      entries: harEntries,
    },
  };
  return JSON.stringify(har, null, 2);
}
