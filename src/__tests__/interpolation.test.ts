import { describe, expect, it } from "vitest";
import {
  interpolatePreviewUrl,
  interpolateTemplate,
  redactSecrets,
  SECRET_MASK,
} from "../utils/interpolation";

describe("Environment interpolation and secret masking", () => {
  const vars = [
    { key: "baseUrl", value: "http://127.0.0.1:9099", secret: false, enabled: true },
    { key: "apiKey", value: "key-live-777", secret: true, enabled: true },
    { key: "disabled", value: "skip-me", secret: false, enabled: false },
  ];

  it("interpolates enabled variables and preserves unknown or disabled ones", () => {
    expect(interpolateTemplate("{{ baseUrl }}/v1/{{unknown}}/{{disabled}}", vars)).toBe(
      "http://127.0.0.1:9099/v1/{{unknown}}/{{disabled}}"
    );
  });

  it("masks secret variable values in preview URLs and text", () => {
    const preview = interpolatePreviewUrl(
      "{{baseUrl}}/items",
      [{ key: "key", value: "{{apiKey}}", enabled: true }],
      vars
    );
    expect(preview).toContain("http://127.0.0.1:9099/items?key=");
    expect(preview).not.toContain("key-live-777");
    expect(preview).toContain(SECRET_MASK);

    expect(redactSecrets("Bearer key-live-777", vars)).toBe(`Bearer ${SECRET_MASK}`);
  });
});
