import { describe, expect, it } from "vitest";
import { generateSmartMockJson } from "../utils/jsonFaker";

describe("Apifox-style Smart Mock JSON generator", () => {
  it("generates a realistic starter payload when body is empty or {}", () => {
    const parsed = JSON.parse(generateSmartMockJson("{}")) as Record<string, unknown>;
    expect(typeof parsed.requestId).toBe("string");
    expect(String(parsed.requestId)).toMatch(/^[0-9a-f-]{36}$/);
    expect(String(parsed.email)).toContain("@example.test");
    expect(typeof parsed.amount).toBe("number");
    expect(parsed.active).toBe(true);
    expect(String(parsed.createdAt)).toContain("T");
  });

  it("populates nested objects and arrays based on semantic field names", () => {
    const template = JSON.stringify({
      traceId: "",
      user: {
        fullName: "",
        email: "",
        phone: "",
        avatarUrl: "",
        isVerified: false,
      },
      order: {
        totalPrice: 0,
        currency: "",
        createdAt: "",
      },
      tags: [],
    });

    const result = JSON.parse(generateSmartMockJson(template)) as {
      traceId: string;
      user: {
        fullName: string;
        email: string;
        phone: string;
        avatarUrl: string;
        isVerified: boolean;
      };
      order: {
        totalPrice: number;
        currency: string;
        createdAt: string;
      };
      tags: string[];
    };

    expect(result.traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.user.fullName.length).toBeGreaterThan(2);
    expect(result.user.email).toMatch(/@example\.test$/);
    expect(result.user.phone).toMatch(/^\+86-138\d{8}$/);
    expect(result.user.avatarUrl).toMatch(/^https:\/\/cdn\.example\.test\//);
    expect(result.user.isVerified).toBe(true);
    expect(result.order.totalPrice).toBeGreaterThan(0);
    expect(result.order.currency).toBe("USD");
    expect(result.order.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.tags).toHaveLength(1);
  });
});
