import { describe, expect, it } from "vitest";
import type { CollectionFile, HttpRequestSpec } from "../types/api";
import {
  moveCollectionRequestToFolder,
  moveRequestToFolder,
  normalizeFolderSegments,
  reorderArrayById,
  reorderCollectionRequests,
} from "../utils/dndReorder";
import { buildRequestFolderTree } from "../utils/folderTree";

function makeRequest(id: string, name: string, method = "GET"): HttpRequestSpec {
  return {
    id,
    name,
    method,
    url: `https://api.example.com/${id}`,
    params: [],
    headers: [],
    auth: { type: "none" },
    body: { mode: "none" },
    assertions: [],
    timeoutMs: 10000,
    followRedirects: true,
  };
}

function makeCollection(requests: HttpRequestSpec[]): CollectionFile {
  return {
    id: "col-1",
    name: "Core API",
    fileName: "core-api.json",
    description: "Core endpoints",
    requests,
  };
}

describe("dndReorder utilities", () => {
  describe("reorderArrayById", () => {
    it("moves an item forward cleanly without mutating the original array", () => {
      const items = [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
      ];
      const snapshot = items.map((i) => i.id);

      const reordered = reorderArrayById(items, (i) => i.id, "a", "c");
      expect(reordered.map((i) => i.id)).toEqual(["b", "c", "a", "d"]);
      expect(reordered).not.toBe(items);
      expect(items.map((i) => i.id)).toEqual(snapshot);
    });

    it("moves an item backward cleanly", () => {
      const items = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
      const reordered = reorderArrayById(items, (i) => i.id, "4", "2");
      expect(reordered.map((i) => i.id)).toEqual(["1", "4", "2", "3"]);
    });

    it("returns a shallow copy unchanged when ids are equal or missing", () => {
      const items = [{ id: "x" }, { id: "y" }];
      const same = reorderArrayById(items, (i) => i.id, "x", "x");
      expect(same).toEqual(items);
      expect(same).not.toBe(items);

      const missingFrom = reorderArrayById(items, (i) => i.id, "missing", "y");
      expect(missingFrom).toEqual(items);
      expect(missingFrom).not.toBe(items);

      const missingTo = reorderArrayById(items, (i) => i.id, "x", "missing");
      expect(missingTo).toEqual(items);
      expect(missingTo).not.toBe(items);
    });
  });

  describe("normalizeFolderSegments", () => {
    it("normalizes slash variants and treats empty or __root__ as root", () => {
      expect(normalizeFolderSegments("")).toEqual([]);
      expect(normalizeFolderSegments("   ")).toEqual([]);
      expect(normalizeFolderSegments("__root__")).toEqual([]);
      expect(normalizeFolderSegments("Auth/Tokens")).toEqual(["Auth", "Tokens"]);
      expect(normalizeFolderSegments(" / Auth / Tokens / ")).toEqual(["Auth", "Tokens"]);
    });
  });

  describe("moveRequestToFolder", () => {
    it("moves a root request into a nested folder preserving leaf name", () => {
      const reqs = [
        makeRequest("r1", "Health Check"),
        makeRequest("r2", "Auth / Login", "POST"),
      ];

      const moved = moveRequestToFolder(reqs, "r1", "System/Health");
      expect(moved[0]?.name).toBe("System / Health / Health Check");
      expect(moved[1]).toBe(reqs[1]);
      expect(reqs[0]?.name).toBe("Health Check");
    });

    it("moves a nested request to another folder and preserves leaf name", () => {
      const reqs = [
        makeRequest("r1", "Auth / Tokens / Refresh", "POST"),
        makeRequest("r2", "Users / Profile"),
      ];

      const moved = moveRequestToFolder(reqs, "r1", "Security / OAuth2");
      expect(moved[0]?.name).toBe("Security / OAuth2 / Refresh");
      expect(reqs[0]?.name).toBe("Auth / Tokens / Refresh");

      const tree = buildRequestFolderTree(moved);
      const sec = tree.folders.find((f) => f.name === "Security");
      expect(sec?.folders[0]?.name).toBe("OAuth2");
      expect(sec?.folders[0]?.requests[0]?.leafName).toBe("Refresh");
    });

    it("moves a nested request back to root when targetFolder is empty or __root__", () => {
      const reqs = [makeRequest("r1", "Billing / Invoices / Create", "POST")];

      const toEmpty = moveRequestToFolder(reqs, "r1", "");
      expect(toEmpty[0]?.name).toBe("Create");

      const toRootId = moveRequestToFolder(reqs, "r1", "__root__");
      expect(toRootId[0]?.name).toBe("Create");
    });

    it("preserves slash paths inside unspaced leaf names like URL routes", () => {
      const reqs = [makeRequest("r1", "GET /api/v1/users")];
      const moved = moveRequestToFolder(reqs, "r1", "Users");
      expect(moved[0]?.name).toBe("Users / GET /api/v1/users");

      const movedBack = moveRequestToFolder(moved, "r1", "");
      expect(movedBack[0]?.name).toBe("GET /api/v1/users");
    });

    it("leaves requests intact when requestId does not exist or folder is unchanged", () => {
      const reqs = [makeRequest("r1", "Auth / Login")];

      const unknown = moveRequestToFolder(reqs, "unknown", "Billing");
      expect(unknown).toEqual(reqs);
      expect(unknown).not.toBe(reqs);

      const unchanged = moveRequestToFolder(reqs, "r1", "Auth");
      expect(unchanged[0]).toBe(reqs[0]);
    });
  });

  describe("reorderCollectionRequests & moveCollectionRequestToFolder", () => {
    it("immutably reorders requests in a CollectionFile", () => {
      const r1 = makeRequest("r1", "List Users");
      const r2 = makeRequest("r2", "Create User", "POST");
      const r3 = makeRequest("r3", "Delete User", "DELETE");
      const col = makeCollection([r1, r2, r3]);

      const updated = reorderCollectionRequests(col, "r3", "r1");
      expect(updated).not.toBe(col);
      expect(updated.requests).not.toBe(col.requests);
      expect(updated.requests.map((r) => r.id)).toEqual(["r3", "r1", "r2"]);
      expect(col.requests.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
      expect(updated.name).toBe("Core API");
    });

    it("immutably moves a request to a folder inside a CollectionFile", () => {
      const col = makeCollection([
        makeRequest("r1", "Auth / Login", "POST"),
        makeRequest("r2", "Ping"),
      ]);

      const updated = moveCollectionRequestToFolder(col, "r2", "Ops/Checks");
      expect(updated).not.toBe(col);
      expect(updated.requests[1]?.name).toBe("Ops / Checks / Ping");
      expect(col.requests[1]?.name).toBe("Ping");
    });
  });
});
