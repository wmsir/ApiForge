import { describe, expect, it } from "vitest";
import {
  computeDigestHex,
  computeHmacSha256Hex,
  computeMd5,
  formatHexDump,
  parseHarToProxyEntries,
} from "../utils/cryptoTools";
import { generateQrMatrix, generateQrSvg } from "../utils/qrCode";

describe("Reqable-parity crypto, Hex, HAR & QR utilities", () => {
  it("computes exact RFC 1321 MD5 digests and WebCrypto SHA-256 / HMAC-SHA256", async () => {
    expect(computeMd5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(computeMd5("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(computeMd5("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");

    const sha256 = await computeDigestHex("SHA-256", "abc");
    expect(sha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    const hmac = await computeHmacSha256Hex("key", "The quick brown fox jumps over the lazy dog");
    expect(hmac).toBe("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  });

  it("formats 16-byte hex + ASCII dumps and parses HAR 1.2 entries into ProxyTrafficEntry", () => {
    const dump = formatHexDump("Hello ApiForge!");
    expect(dump).toContain("00000000  48 65 6c 6c 6f 20 41 70");
    expect(dump).toContain("|Hello ApiForge!|");

    const har = JSON.stringify({
      log: {
        version: "1.2",
        entries: [
          {
            startedDateTime: "2026-12-25T10:00:00.000Z",
            time: 85,
            request: {
              method: "POST",
              url: "https://api.example.com/v1/orders",
              headers: [{ name: "Content-Type", value: "application/json" }],
              postData: { text: '{"qty":2}' },
            },
            response: {
              status: 201,
              headers: [{ name: "Content-Type", value: "application/json" }],
              content: { size: 12, mimeType: "application/json", text: '{"id":"o-1"}' },
            },
          },
        ],
      },
    });

    const entries = parseHarToProxyEntries(har);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.method).toBe("POST");
    expect(entries[0]?.status).toBe(201);
    expect(entries[0]?.host).toBe("api.example.com");
    expect(entries[0]?.tags).toEqual(["har"]);
    expect(entries[0]?.responseBodyPreview).toBe('{"id":"o-1"}');
  });

  it("generates valid QR code matrices with finder patterns and crisp SVG output", () => {
    const matrix = generateQrMatrix("http://192.168.1.100:8899/apiforge-ca.crt");
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect(matrix.length % 4).toBe(1);
    // Top-left 7x7 finder outer border must be dark
    expect(matrix[0]?.[0]).toBe(true);
    expect(matrix[0]?.[6]).toBe(true);
    expect(matrix[6]?.[0]).toBe(true);
    expect(matrix[3]?.[3]).toBe(true);

    const svg = generateQrSvg("http://192.168.1.100:8899/apiforge-ca.crt");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain("<rect ");
    expect(svg.endsWith("</svg>")).toBe(true);
  });
});
