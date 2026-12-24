import type { ClipboardEvent } from "react";
import { fmt, type I18nDict } from "../i18n";
import { extractErrorMessage, parseCurlCommand } from "../services/tauriBridge";
import type { HttpRequestSpec, HttpResponseData, SavedResponseExample } from "../types/api";
import { generateAssertionsFromResponse } from "../utils/assertionGenerator";
import { syncPathParams } from "../utils/pathParams";

interface UseHttpRequestActionsArgs {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
  onSaveAsMock?: (req: HttpRequestSpec, resp: HttpResponseData) => void;
  onNotify: (msg: string) => void;
}

export function useHttpRequestActions({
  dict,
  request,
  onChange,
  onSaveAsMock,
  onNotify,
}: UseHttpRequestActionsArgs) {
  const handleUrlChange = (nextUrl: string) => {
    const synced = syncPathParams(nextUrl, request.pathParams ?? []);
    onChange({ ...request, url: nextUrl, pathParams: synced });
  };

  const handleUrlPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text").trim();
    if (!/^curl\s+/i.test(pasted)) return;
    e.preventDefault();
    void parseCurlCommand(pasted)
      .then((parsed) => {
        onChange({
          ...parsed,
          id: request.id,
          name: request.name.trim() && request.name !== dict.newRequest ? request.name : parsed.name,
          pathParams: syncPathParams(parsed.url, parsed.pathParams ?? []),
        });
        onNotify(dict.toastPastedCurl);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  const handleAddExtractor = (expression: string, targetVar: string) => {
    onChange({
      ...request,
      extractors: [
        ...(request.extractors ?? []),
        {
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          enabled: true,
          name: targetVar,
          source: "json_path",
          expression,
          targetVar,
          secret: false,
        },
      ],
    });
    onNotify(`${dict.extractorAdded}: ${targetVar}`);
  };

  const handleAddAssertion = (path: string, expected: string) => {
    onChange({
      ...request,
      assertions: [
        ...request.assertions,
        {
          id: `asrt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          kind: "json_field_equals",
          target: path,
          expected,
          enabled: true,
        },
      ],
    });
    onNotify(`${dict.assertionAdded}: ${path}`);
  };

  const handleAutoGenerateAssertions = (resp: HttpResponseData) => {
    const added = generateAssertionsFromResponse(resp, request.assertions);
    if (added.length === 0) {
      onNotify(dict.autoAssertionsNoneNew);
      return;
    }
    onChange({ ...request, assertions: [...request.assertions, ...added] });
    onNotify(fmt(dict.toastAutoAssertions, { count: added.length }));
  };

  const handleSaveExample = (resp: HttpResponseData) => {
    const ex: SavedResponseExample = {
      id: `ex-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: `${resp.status} ${resp.statusText || "Response"}`,
      status: resp.status,
      statusText: resp.statusText,
      contentType: resp.contentType,
      headers: resp.headers,
      body: resp.body.slice(0, 100_000),
      createdAtMs: Date.now(),
    };
    onChange({ ...request, examples: [ex, ...(request.examples ?? [])].slice(0, 20) });
    onNotify(dict.toastSavedExample);
  };

  const handleDeleteExample = (exId: string) => {
    onChange({ ...request, examples: (request.examples ?? []).filter((e) => e.id !== exId) });
  };

  const handleCreateMockFromExample = (ex: SavedResponseExample) => {
    if (!onSaveAsMock) return;
    onSaveAsMock(request, {
      status: ex.status,
      statusText: ex.statusText,
      durationMs: 0,
      sizeBytes: ex.body.length,
      headers: ex.headers,
      body: ex.body,
      contentType: ex.contentType,
      finalUrl: request.url,
      assertions: [],
    });
  };

  return {
    handleUrlChange,
    handleUrlPaste,
    handleAddExtractor,
    handleAddAssertion,
    handleAutoGenerateAssertions,
    handleSaveExample,
    handleDeleteExample,
    handleCreateMockFromExample,
  };
}
