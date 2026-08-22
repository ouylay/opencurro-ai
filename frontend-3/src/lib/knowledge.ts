import type { KnowledgeFile } from "@/types";

/** Virtual root every knowledge file lives under (used only for display). */
export const KNOWLEDGE_ROOT = "knowledge/";

/**
 * Normalize a user/agent-supplied knowledge path to a clean relative path under the knowledge
 * root. Strips a leading "/knowledge/" or "knowledge/", collapses slashes, and returns "" when the
 * path is empty or contains "." / ".." traversal segments (the caller treats "" as invalid).
 */
export function normalizeKnowledgePath(raw: string): string {
  let p = (raw ?? "").trim().replace(/\\/g, "/");
  if (!p) return "";
  p = p.replace(/^\.\//, "").replace(/^\/+/, "");
  if (/^knowledge\//i.test(p)) p = p.slice("knowledge/".length);
  p = p.replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/+$/, "");
  if (!p) return "";
  for (const seg of p.split("/")) {
    if (seg === "" || seg === "." || seg === "..") return "";
  }
  return p;
}

/**
 * Merge persisted knowledge files into a clean, de-duplicated list. There are NO defaults — an
 * empty array is a valid knowledge base. Invalid/traversing/duplicate entries are dropped. Files
 * are returned sorted by path so the tree renders deterministically. Never throws.
 */
export function normalizeKnowledgeFiles(userFiles: unknown): KnowledgeFile[] {
  const seen = new Set<string>();
  const result: KnowledgeFile[] = [];
  if (Array.isArray(userFiles)) {
    for (const file of userFiles) {
      if (!file || typeof file !== "object") continue;
      const rawPath = typeof (file as KnowledgeFile).path === "string" ? (file as KnowledgeFile).path : "";
      const path = normalizeKnowledgePath(rawPath);
      if (!path) continue;
      const key = path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const content = typeof (file as KnowledgeFile).content === "string" ? (file as KnowledgeFile).content : "";
      result.push({ path, content });
    }
  }
  result.sort((a, b) => a.path.localeCompare(b.path));
  return result;
}

/** A node in the knowledge file tree rendered by the Knowledge manager. */
export interface KnowledgeTreeNode {
  name: string;
  /** Full path for files; undefined for folders. */
  path?: string;
  type: "file" | "dir";
  children: KnowledgeTreeNode[];
}

/** Build a nested folder/file tree from a flat list of knowledge files (for the UI explorer). */
export function buildKnowledgeTree(files: KnowledgeFile[]): KnowledgeTreeNode[] {
  const root: KnowledgeTreeNode = { name: "", type: "dir", children: [] };

  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const segments = file.path.split("/");
    let node = root;
    segments.forEach((seg, i) => {
      const isFile = i === segments.length - 1;
      let child = node.children.find((c) => c.name === seg && (isFile ? c.type === "file" : c.type === "dir"));
      if (!child) {
        child = {
          name: seg,
          type: isFile ? "file" : "dir",
          path: isFile ? file.path : undefined,
          children: [],
        };
        node.children.push(child);
      }
      node = child;
    });
  }

  const sortNodes = (nodes: KnowledgeTreeNode[]): KnowledgeTreeNode[] => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) if (n.children.length > 0) sortNodes(n.children);
    return nodes;
  };

  return sortNodes(root.children);
}

/** A rough character count of the whole knowledge base (used for a summary badge). */
export function knowledgeTotalChars(files: KnowledgeFile[]): number {
  return files.reduce((sum, f) => sum + f.content.length, 0);
}
