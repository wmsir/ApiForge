import { describe, expect, it } from "vitest";
import type { HttpRequestSpec } from "../types/api";
import { buildRequestFolderTree, countTreeRequests, splitRequestPath } from "../utils/folderTree";

function mkReq(id: string, name: string): HttpRequestSpec {
  return {
    id,
    name,
    method: "GET",
    url: "https://api.test",
    params: [],
    headers: [],
    auth: { type: "none" },
    body: { mode: "none" },
    assertions: [],
    timeoutMs: 5000,
    followRedirects: true,
  };
}

describe("folderTree", () => {
  it("splits slash-delimited folder paths cleanly", () => {
    expect(splitRequestPath("Users / Admin / Ban User")).toEqual({
      folders: ["Users", "Admin"],
      leaf: "Ban User",
    });
    expect(splitRequestPath("Health Check")).toEqual({
      folders: [],
      leaf: "Health Check",
    });
  });

  it("groups nested requests into collapsible folder tree while keeping flat root items", () => {
    const tree = buildRequestFolderTree([
      mkReq("1", "Health"),
      mkReq("2", "Auth / Login"),
      mkReq("3", "Auth / Tokens / Refresh"),
      mkReq("4", "Auth / Logout"),
    ]);
    expect(tree.requests.map((r) => r.leafName)).toEqual(["Health"]);
    expect(tree.folders).toHaveLength(1);
    const auth = tree.folders[0]!;
    expect(auth.name).toBe("Auth");
    expect(auth.requests.map((r) => r.leafName)).toEqual(["Login", "Logout"]);
    expect(auth.folders[0]?.name).toBe("Tokens");
    expect(auth.folders[0]?.requests[0]?.leafName).toBe("Refresh");
    expect(countTreeRequests(auth)).toBe(3);
  });
});
