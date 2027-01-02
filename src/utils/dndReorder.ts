import type { CollectionFile, HttpRequestSpec } from "../types/api";
import { splitRequestPath } from "./folderTree";

const ROOT_FOLDER_ID = "__root__";

/**
 * Splits and cleans a target folder path (`"Auth/Tokens"`, `"Auth / Tokens"`, `""`, or `"__root__"`).
 */
export function normalizeFolderSegments(targetFolder: string): string[] {
  const trimmed = targetFolder.trim();
  if (!trimmed || trimmed === ROOT_FOLDER_ID) return [];
  return trimmed
    .split(/\s*\/\s*/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== ROOT_FOLDER_ID);
}

/**
 * Immutably moves the item identified by `fromId` to the index of `toId`.
 * Returns a shallow copy in original order if either id is missing or equal.
 */
export function reorderArrayById<T>(
  items: readonly T[],
  getId: (item: T) => string,
  fromId: string,
  toId: string
): T[] {
  const next = [...items];
  if (!fromId || !toId || fromId === toId) return next;

  const fromIndex = next.findIndex((item) => getId(item) === fromId);
  const toIndex = next.findIndex((item) => getId(item) === toId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return next;

  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return next;
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Immutably moves a request into `targetFolder` by updating its `"Folder / Sub / Leaf"` prefix
 * while cleanly preserving the request leaf name. Passing `""` or `"__root__"` moves it to root.
 */
export function moveRequestToFolder(
  requests: readonly HttpRequestSpec[],
  requestId: string,
  targetFolder: string
): HttpRequestSpec[] {
  if (!requestId) return [...requests];
  const segments = normalizeFolderSegments(targetFolder);

  return requests.map((req) => {
    if (req.id !== requestId) return req;
    const { leaf } = splitRequestPath(req.name);
    const nextName = segments.length > 0 ? `${segments.join(" / ")} / ${leaf}` : leaf;
    if (nextName === req.name) return req;
    return { ...req, name: nextName };
  });
}

/**
 * Immutably reorders requests inside a collection without mutating the collection or its array.
 */
export function reorderCollectionRequests(
  col: CollectionFile,
  fromId: string,
  toId: string
): CollectionFile {
  const nextRequests = reorderArrayById(col.requests, (req) => req.id, fromId, toId);
  return {
    ...col,
    requests: nextRequests,
  };
}

/**
 * Immutably moves a request inside a collection to a target folder path.
 */
export function moveCollectionRequestToFolder(
  col: CollectionFile,
  requestId: string,
  targetFolder: string
): CollectionFile {
  const nextRequests = moveRequestToFolder(col.requests, requestId, targetFolder);
  return {
    ...col,
    requests: nextRequests,
  };
}
