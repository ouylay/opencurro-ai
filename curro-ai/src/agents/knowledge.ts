import type {
  KnowledgeFile,
  KnowledgeRuntime,
  ToolContext,
  ToolResult,
} from "./tools/types.js";

/** Virtual root every knowledge path lives under (used only for display/labels). */
export const KNOWLEDGE_ROOT = "/knowledge/";

/** Maximum number of lines knowledge_read returns when no explicit limit is given. */
export const MAX_KNOWLEDGE_READ_LINES = 4000;
/** Width of the right-aligned line-number field for `cat -n` style read output. */
const LINE_NUMBER_WIDTH = 6;
/** Cap on the number of files a single search reports (defensive, keeps results readable). */
const MAX_SEARCH_FILES = 200;
/** Cap on the number of matching lines reported per file. */
const MAX_SEARCH_MATCHES_PER_FILE = 100;

/**
 * Build the KnowledgeRuntime bound to a single main-agent turn. Injected into the ToolContext so
 * the `knowledge` tool can search/read/create/edit/delete/list knowledge files. Knowledge lives in
 * the user's browser (localStorage) and travels with each turn; the runtime keeps a per-turn
 * mutable snapshot so reads/writes within the same turn stay consistent, and emits
 * `knowledge_updated` on every mutation so the frontend persists the change back to the browser.
 *
 * Unlike memory, the knowledge base has NO pre-added/default files. It is entirely user- and
 * agent-authored, starts empty, and imposes no per-file character limits.
 */
export function createKnowledgeRuntime(initial: KnowledgeFile[]): KnowledgeRuntime {
  const runner = new KnowledgeRunner(initial);
  return {
    get files(): KnowledgeFile[] {
      return runner.list();
    },
    hasKnowledge: () => runner.hasKnowledge(),
    firstMessageHint: () => runner.firstMessageHint(),
    list: () => runner.opList(),
    read: (path, opts) => runner.opRead(path, opts),
    create: (path, content, ctx) => runner.opCreate(path, content, ctx),
    edit: (path, oldStr, newStr, ctx) => runner.opEdit(path, oldStr, newStr, ctx),
    remove: (path, ctx) => runner.opDelete(path, ctx),
    search: (query) => runner.opSearch(query),
  };
}

class KnowledgeRunner {
  private current: KnowledgeFile[];

  constructor(initial: KnowledgeFile[]) {
    this.current = normalizeKnowledgeFiles(initial);
  }

  /** Immutable copy of the current knowledge files. */
  list(): KnowledgeFile[] {
    return this.current.map((file) => ({ ...file }));
  }

  /** True when the user has at least one knowledge file this turn. */
  hasKnowledge(): boolean {
    return this.current.length > 0;
  }

  /**
   * The hint appended to the user's FIRST message of a conversation when a knowledge base exists.
   * It does NOT dump file contents (knowledge can be large); it tells the agent a knowledge base is
   * available and how to reach it, plus a compact tree so the agent knows what exists.
   */
  firstMessageHint(): string {
    if (this.current.length === 0) return "";
    const tree = buildTree(this.current.map((f) => f.path));
    return [
      "<knowledge_base_available>",
      "The user has a personal knowledge base of durable reference files (docs, notes, uploaded",
      "content, scraped URLs). It is NOT loaded into this conversation automatically. Whenever the",
      "task could benefit from the user's own documentation, prior context, or reference material,",
      "use the `knowledge` tool to consult it before answering or acting:",
      "- knowledge_search to find where relevant information lives (returns file paths + line numbers),",
      "- knowledge_list to browse everything available,",
      "- knowledge_read to load a specific file's contents.",
      "Do not guess when the knowledge base likely contains the answer — look it up. This hint is shown",
      "only once, here at the start; on later turns rely on the `knowledge` tool to reach it again.",
      "",
      "Current knowledge files:",
      tree,
      "</knowledge_base_available>",
    ].join("\n");
  }

  // ---- Operations ---------------------------------------------------------

  opList(): ToolResult {
    const files = this.current.map((file) => ({
      path: file.path,
      chars: file.content.length,
      lines: countLines(file.content),
    }));
    return {
      ok: true,
      data: {
        count: files.length,
        files,
        tree: buildTree(this.current.map((f) => f.path)),
        message:
          files.length === 0
            ? "The knowledge base is empty. Use knowledge_create to add a knowledge file."
            : "Use knowledge_read with an exact path to load a file's contents, or knowledge_search " +
              "to find which file contains the information you need.",
      },
    };
  }

  opRead(
    rawPath: string,
    opts?: { limit?: number; offset?: number; returnLineNumber?: boolean },
  ): ToolResult {
    const norm = normalizeKnowledgePath(rawPath);
    if (norm.error) return invalidPath(norm.error);
    const file = this.find(norm.path);
    if (!file) return notFound(norm.path, this.current);

    const allLines = file.content.split("\n");
    const totalLines = allLines.length;

    const offset = opts?.offset && opts.offset >= 1 ? Math.floor(opts.offset) : 1;
    const limit = opts?.limit && opts.limit >= 1 ? Math.floor(opts.limit) : MAX_KNOWLEDGE_READ_LINES;
    const startIndex = offset - 1;

    if (startIndex >= totalLines && totalLines > 0) {
      return {
        ok: false,
        error: {
          code: "knowledge_offset_out_of_range",
          message:
            `offset ${offset} is beyond the end of "${KNOWLEDGE_ROOT}${file.path}" which has ` +
            `${totalLines} line(s). Use an offset between 1 and ${totalLines}.`,
          total_lines: totalLines,
        },
      };
    }

    const endIndex = Math.min(startIndex + limit, totalLines);
    const slice = allLines.slice(startIndex, endIndex);
    const returnLineNumber = opts?.returnLineNumber === true;

    const content = returnLineNumber
      ? slice
          .map((line, i) => `${String(startIndex + i + 1).padStart(LINE_NUMBER_WIDTH, " ")}\t${line}`)
          .join("\n")
      : slice.join("\n");

    return {
      ok: true,
      data: {
        path: file.path,
        content,
        chars: file.content.length,
        total_lines: totalLines,
        first_line: totalLines === 0 ? 0 : startIndex + 1,
        last_line: endIndex,
        truncated: endIndex < totalLines,
      },
    };
  }

  opCreate(rawPath: string, content: unknown, ctx: ToolContext): ToolResult {
    const norm = normalizeKnowledgePath(rawPath);
    if (norm.error) return invalidPath(norm.error);
    if (typeof content !== "string") {
      return {
        ok: false,
        error: {
          code: "knowledge_content_required",
          message:
            "knowledge_create requires a string `content` field containing the complete file contents.",
        },
      };
    }

    if (this.find(norm.path)) {
      return {
        ok: false,
        error: {
          code: "knowledge_already_exists",
          message:
            `A knowledge file already exists at "${KNOWLEDGE_ROOT}${norm.path}". Do not recreate it — ` +
            "use knowledge_edit to update it, or knowledge_read to inspect it first.",
          path: norm.path,
        },
      };
    }

    this.current.push({ path: norm.path, content });
    this.emit(ctx);
    return {
      ok: true,
      data: {
        path: norm.path,
        chars: content.length,
        lines: countLines(content),
        created: true,
        message: `Knowledge file "${KNOWLEDGE_ROOT}${norm.path}" created (${content.length} chars).`,
      },
    };
  }

  opEdit(rawPath: string, oldStr: unknown, newStr: unknown, ctx: ToolContext): ToolResult {
    const norm = normalizeKnowledgePath(rawPath);
    if (norm.error) return invalidPath(norm.error);
    if (typeof oldStr !== "string" || oldStr.length === 0) {
      return {
        ok: false,
        error: {
          code: "knowledge_old_str_required",
          message:
            "knowledge_edit requires a non-empty `old_str` that matches text in the file exactly.",
        },
      };
    }
    const replacement = typeof newStr === "string" ? newStr : "";

    const file = this.find(norm.path);
    if (!file) return notFound(norm.path, this.current);

    const occurrences = countOccurrences(file.content, oldStr);
    if (occurrences === 0) {
      return {
        ok: false,
        error: {
          code: "knowledge_old_str_not_found",
          message:
            `The provided old_str was not found in "${KNOWLEDGE_ROOT}${file.path}". It must match the ` +
            "existing text exactly, including whitespace and line breaks. Read the file again with " +
            "knowledge_read and retry with an exact snippet.",
        },
      };
    }
    if (occurrences > 1) {
      return {
        ok: false,
        error: {
          code: "knowledge_old_str_not_unique",
          message:
            `The provided old_str appears ${occurrences} times in "${KNOWLEDGE_ROOT}${file.path}". Provide ` +
            "a larger, unique snippet so exactly one location is replaced.",
          occurrences,
        },
      };
    }

    const nextContent = file.content.replace(oldStr, replacement);
    this.upsert(file.path, nextContent);
    this.emit(ctx);
    return {
      ok: true,
      data: {
        path: file.path,
        chars: nextContent.length,
        lines: countLines(nextContent),
        message: `Knowledge file "${KNOWLEDGE_ROOT}${file.path}" edited (${nextContent.length} chars).`,
      },
    };
  }

  opDelete(rawPath: string, ctx: ToolContext): ToolResult {
    const norm = normalizeKnowledgePath(rawPath);
    if (norm.error) return invalidPath(norm.error);

    const index = this.findIndex(norm.path);
    if (index === -1) return notFound(norm.path, this.current);

    const [removed] = this.current.splice(index, 1);
    this.emit(ctx);
    return {
      ok: true,
      data: {
        path: removed?.path ?? norm.path,
        deleted: true,
        message: `Knowledge file "${KNOWLEDGE_ROOT}${removed?.path ?? norm.path}" deleted.`,
      },
    };
  }

  opSearch(rawQuery: unknown): ToolResult {
    const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
    if (query.length === 0) {
      return {
        ok: false,
        error: {
          code: "knowledge_query_required",
          message: "knowledge_search requires a non-empty `query` describing what to look for.",
        },
      };
    }

    const needle = query.toLowerCase();
    const matches: Array<{
      path: string;
      line_numbers: number[];
      lines: Array<{ line: number; text: string }>;
      match_count: number;
    }> = [];

    for (const file of this.current) {
      if (matches.length >= MAX_SEARCH_FILES) break;
      const fileLines = file.content.split("\n");
      const hitLines: Array<{ line: number; text: string }> = [];
      for (let i = 0; i < fileLines.length; i += 1) {
        if (fileLines[i]!.toLowerCase().includes(needle)) {
          hitLines.push({ line: i + 1, text: truncateLine(fileLines[i]!) });
          if (hitLines.length >= MAX_SEARCH_MATCHES_PER_FILE) break;
        }
      }
      if (hitLines.length > 0) {
        matches.push({
          path: file.path,
          line_numbers: hitLines.map((h) => h.line),
          lines: hitLines,
          match_count: hitLines.length,
        });
      }
    }

    return {
      ok: true,
      data: {
        query,
        file_count: matches.length,
        matches,
        formatted: formatSearchMatches(matches),
        message:
          matches.length === 0
            ? `No knowledge files contain "${query}". Try knowledge_list to browse everything, or a ` +
              "broader query."
            : `Found "${query}" in ${matches.length} knowledge file(s). Use knowledge_read on a path ` +
              "(optionally with offset/limit near a reported line number) to load its contents.",
      },
    };
  }

  // ---- Internal helpers ---------------------------------------------------

  private emit(ctx: ToolContext): void {
    ctx.emit?.("knowledge_updated", { knowledgeFiles: this.list() });
  }

  private find(path: string): KnowledgeFile | undefined {
    const key = path.toLowerCase();
    return this.current.find((f) => f.path.toLowerCase() === key);
  }

  private findIndex(path: string): number {
    const key = path.toLowerCase();
    return this.current.findIndex((f) => f.path.toLowerCase() === key);
  }

  private upsert(path: string, content: string): void {
    const index = this.findIndex(path);
    if (index === -1) this.current.push({ path, content });
    else this.current[index] = { path, content };
  }
}

// ---- Pure helpers ---------------------------------------------------------

function countLines(content: string): number {
  if (content.length === 0) return 0;
  return content.split("\n").length;
}

function truncateLine(line: string, max = 400): string {
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/**
 * Render search matches as a compact human/agent-readable block: each file path followed by the
 * line numbers (and their text) where the query was found — nothing else.
 */
function formatSearchMatches(
  matches: Array<{ path: string; lines: Array<{ line: number; text: string }> }>,
): string {
  if (matches.length === 0) return "";
  const blocks: string[] = [];
  for (const match of matches) {
    const lines = [`${KNOWLEDGE_ROOT}${match.path}`];
    for (const hit of match.lines) {
      lines.push(`  ${hit.line}: ${hit.text}`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

/**
 * Validate and normalize a client/LLM-supplied knowledge path to a clean relative path under the
 * knowledge root. Accepts "docs.md", "/knowledge/docs/api.md", "knowledge/notes.md", etc. Rejects
 * empty paths, "." / ".." segments (traversal), and absolute escapes.
 */
export function normalizeKnowledgePath(
  raw: unknown,
): { path: string; error?: undefined } | { path: ""; error: string } {
  let p = String(raw ?? "").trim().replace(/\\/g, "/");
  if (!p) {
    return {
      path: "",
      error: 'A knowledge `knowledge_path` is required (e.g. "docs.md" or "docs/api.md").',
    };
  }
  p = p.replace(/^\.\//, "").replace(/^\/+/, "");
  if (/^knowledge\//i.test(p)) p = p.slice("knowledge/".length);
  p = p.replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/+$/, "");
  if (!p) {
    return { path: "", error: "The knowledge `knowledge_path` cannot be empty or the knowledge root itself." };
  }

  const segments = p.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      return {
        path: "",
        error:
          'Invalid knowledge path. Use a simple relative path under /knowledge/ such as "docs.md" or ' +
          '"docs/api.md" — no "..", ".", or absolute segments are allowed.',
      };
    }
  }
  return { path: p };
}

/**
 * Defensively coerce arbitrary client input into a well-typed knowledge file list. Non-arrays
 * become an empty list; invalid/duplicate/traversing paths are dropped. There are NO pre-added
 * files — an empty knowledge base is the valid default. Never throws.
 */
export function normalizeKnowledgeFiles(raw: unknown): KnowledgeFile[] {
  const out: KnowledgeFile[] = [];
  const seen = new Set<string>();

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const norm = normalizeKnowledgePath(record.path);
      if (norm.error) continue;
      const key = norm.path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        path: norm.path,
        content: typeof record.content === "string" ? record.content : "",
      });
    }
  }

  return out;
}

/** A structured error for a path that failed validation. */
function invalidPath(message: string): ToolResult {
  return { ok: false, error: { code: "knowledge_invalid_path", message } };
}

/** A structured "file not found" error listing what IS available so the model can self-correct. */
function notFound(path: string, files: KnowledgeFile[]): ToolResult {
  return {
    ok: false,
    error: {
      code: "knowledge_not_found",
      message:
        `No knowledge file exists at "${KNOWLEDGE_ROOT}${path}". Call knowledge_list to see the exact ` +
        "available paths, or knowledge_search to find the right file, then retry.",
      available_paths: files.map((f) => f.path),
    },
  };
}

/** Build a compact ASCII tree of the knowledge folder from a flat list of relative paths. */
export function buildTree(paths: string[]): string {
  interface Node {
    children: Map<string, Node>;
    isFile: boolean;
  }
  const root: Node = { children: new Map(), isFile: false };

  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    const segments = path.split("/");
    let node = root;
    segments.forEach((seg, i) => {
      let child = node.children.get(seg);
      if (!child) {
        child = { children: new Map(), isFile: false };
        node.children.set(seg, child);
      }
      if (i === segments.length - 1) child.isFile = true;
      node = child;
    });
  }

  const lines: string[] = ["knowledge/"];
  const walk = (node: Node, prefix: string): void => {
    const entries = [...node.children.entries()].sort((a, b) => {
      const aDir = a[1].children.size > 0;
      const bDir = b[1].children.size > 0;
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a[0].localeCompare(b[0]);
    });
    entries.forEach(([name, child], i) => {
      const last = i === entries.length - 1;
      const isDir = child.children.size > 0;
      lines.push(`${prefix}${last ? "└── " : "├── "}${name}${isDir ? "/" : ""}`);
      if (isDir) walk(child, `${prefix}${last ? "    " : "│   "}`);
    });
  };
  walk(root, "");
  return lines.join("\n");
}
