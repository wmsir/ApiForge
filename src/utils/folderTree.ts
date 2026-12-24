import type { HttpRequestSpec } from "../types/api";

export interface FolderTreeNode {
  id: string;
  name: string;
  folders: FolderTreeNode[];
  requests: { request: HttpRequestSpec; leafName: string }[];
}

export function splitRequestPath(name: string): { folders: string[]; leaf: string } {
  const parts = name
    .split(/\s+\/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length <= 1) {
    return { folders: [], leaf: name.trim() || "Request" };
  }
  return {
    folders: parts.slice(0, -1),
    leaf: parts[parts.length - 1] ?? name,
  };
}

/** Builds a collapsible nested folder tree from `"Folder / Sub / Name"` request naming. */
export function buildRequestFolderTree(requests: HttpRequestSpec[]): FolderTreeNode {
  const root: FolderTreeNode = { id: "__root__", name: "", folders: [], requests: [] };
  const folderMap = new Map<string, FolderTreeNode>();
  folderMap.set("", root);

  for (const req of requests) {
    const { folders, leaf } = splitRequestPath(req.name);
    let parent = root;
    let prefix = "";
    for (const seg of folders) {
      const key = prefix ? `${prefix}/${seg}` : seg;
      let existing = folderMap.get(key);
      if (!existing) {
        existing = { id: key, name: seg, folders: [], requests: [] };
        folderMap.set(key, existing);
        parent.folders.push(existing);
      }
      parent = existing;
      prefix = key;
    }
    parent.requests.push({ request: req, leafName: leaf });
  }
  return root;
}

export function countTreeRequests(node: FolderTreeNode): number {
  let count = node.requests.length;
  for (const f of node.folders) {
    count += countTreeRequests(f);
  }
  return count;
}
