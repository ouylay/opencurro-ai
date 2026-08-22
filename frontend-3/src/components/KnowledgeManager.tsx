import { useMemo, useRef, useState } from "react";
import {
  X,
  BookOpen,
  Plus,
  Pencil,
  Trash2,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderUp,
  Upload,
  Link2,
  Loader2,
  Search,
  FolderClosed,
  FolderOpen,
} from "lucide-react";
import { useStore } from "@/store/useStore";
import type { KnowledgeFile } from "@/types";
import {
  KNOWLEDGE_ROOT,
  buildKnowledgeTree,
  normalizeKnowledgePath,
  knowledgeTotalChars,
  type KnowledgeTreeNode,
} from "@/lib/knowledge";
import { fetchKnowledgeUrl } from "@/lib/api";
import { cn } from "@/utils/cn";

type Tab = "files" | "upload" | "urls";

interface Draft {
  originalPath: string;
  path: string;
  content: string;
  isNew: boolean;
}

const emptyDraft = (path = ""): Draft => ({ originalPath: "", path, content: "", isNew: true });
const toDraft = (file: KnowledgeFile): Draft => ({
  originalPath: file.path,
  path: file.path,
  content: file.content,
  isNew: false,
});

/** Read a File as UTF-8 text, rejecting oversized or binary-looking files. */
async function readTextFile(file: File): Promise<string | null> {
  const MAX_BYTES = 5 * 1024 * 1024; // 5 MB per file
  if (file.size > MAX_BYTES) return null;
  const text = await file.text();
  // Heuristic: a NUL byte in the first 8 KB implies binary content we should not store as text.
  if (text.slice(0, 8192).indexOf("\u0000") !== -1) return null;
  return text;
}

export function KnowledgeManager() {
  const open = useStore((s) => s.knowledgeOpen);
  const setOpen = useStore((s) => s.setKnowledgeOpen);
  const knowledge = useStore((s) => s.knowledge);
  const saveKnowledgeFile = useStore((s) => s.saveKnowledgeFile);
  const deleteKnowledgeFile = useStore((s) => s.deleteKnowledgeFile);

  const [tab, setTab] = useState<Tab>("files");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const close = () => {
    setOpen(false);
    setDraft(null);
    setError(null);
  };
  const closeEditor = () => {
    setDraft(null);
    setError(null);
  };

  const save = () => {
    if (!draft) return;
    const path = normalizeKnowledgePath(draft.path);
    if (!path) return setError("A valid file path is required (e.g. docs/api.md).");
    const err = saveKnowledgeFile(path, draft.content, draft.isNew ? undefined : draft.originalPath);
    if (err) return setError(err);
    closeEditor();
  };

  const totalChars = knowledgeTotalChars(knowledge);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/60 p-4 pt-16 backdrop-blur-sm"
      onClick={close}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-elev)] shadow-2xl fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5 py-4">
          <div className="flex items-center gap-2">
            {draft && (
              <button
                onClick={closeEditor}
                className="text-[var(--color-muted)] transition hover:text-[var(--color-fg)]"
                title="Back"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            <BookOpen className="h-4 w-4 text-[var(--color-accent)]" />
            <h2 className="text-sm font-semibold">
              {draft ? (draft.isNew ? "New Knowledge File" : "Edit Knowledge File") : "Knowledge Base"}
            </h2>
            {!draft && (
              <span className="rounded-full border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                {knowledge.length} file{knowledge.length === 1 ? "" : "s"}
                {totalChars > 0 ? ` · ${totalChars.toLocaleString()} chars` : ""}
              </span>
            )}
          </div>
          <button
            onClick={close}
            className="text-[var(--color-muted)] transition hover:text-[var(--color-fg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {draft ? (
          <KnowledgeEditor draft={draft} setDraft={setDraft} error={error} onSave={save} />
        ) : (
          <>
            <div className="flex items-center gap-1 border-b border-[var(--color-border)] px-3 py-2">
              <TabButton active={tab === "files"} onClick={() => setTab("files")} icon={FileText}>
                Files
              </TabButton>
              <TabButton active={tab === "upload"} onClick={() => setTab("upload")} icon={Upload}>
                Upload
              </TabButton>
              <TabButton active={tab === "urls"} onClick={() => setTab("urls")} icon={Link2}>
                URLs
              </TabButton>
            </div>

            {tab === "files" && (
              <KnowledgeFiles
                knowledge={knowledge}
                onCreate={() => {
                  setError(null);
                  setDraft(emptyDraft());
                }}
                onEdit={(f) => {
                  setError(null);
                  setDraft(toDraft(f));
                }}
                onDelete={deleteKnowledgeFile}
              />
            )}
            {tab === "upload" && <KnowledgeUpload onDone={() => setTab("files")} />}
            {tab === "urls" && <KnowledgeUrls onDone={() => setTab("files")} />}
          </>
        )}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon: Icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition",
        active
          ? "bg-[var(--color-accent)] text-white"
          : "text-[var(--color-muted)] hover:bg-[var(--color-bg-elev2)] hover:text-[var(--color-fg)]",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}

// ---- Files tab: tree + list ------------------------------------------------

function KnowledgeFiles({
  knowledge,
  onCreate,
  onEdit,
  onDelete,
}: {
  knowledge: KnowledgeFile[];
  onCreate: () => void;
  onEdit: (f: KnowledgeFile) => void;
  onDelete: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const byPath = useMemo(() => new Map(knowledge.map((f) => [f.path, f])), [knowledge]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return knowledge;
    return knowledge.filter(
      (f) => f.path.toLowerCase().includes(q) || f.content.toLowerCase().includes(q),
    );
  }, [knowledge, query]);

  const tree = useMemo(() => buildKnowledgeTree(filtered), [filtered]);

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <p className="mb-4 text-xs text-[var(--color-muted)]">
          Your personal knowledge base — durable reference files (docs, notes, uploads, scraped
          URLs) stored only in this browser, never on the server. The agent reads and maintains them
          with its <code>knowledge</code> tool (search, read, create, edit, delete). Nothing is
          created by default — add files below.
        </p>

        {knowledge.length > 0 && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2">
            <Search className="h-3.5 w-3.5 text-[var(--color-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files by path or content…"
              className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--color-muted)]"
            />
          </div>
        )}

        {knowledge.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-[var(--color-border)] py-10 text-center">
            <BookOpen className="h-8 w-8 text-[var(--color-muted)]" />
            <p className="text-sm text-[var(--color-muted)]">
              No knowledge files yet. Create one, or use the Upload / URLs tabs.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--color-muted)]">No files match “{query}”.</p>
        ) : (
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elev2)]/40 p-2">
            <TreeNodes nodes={tree} depth={0} byPath={byPath} onEdit={onEdit} onDelete={onDelete} />
          </div>
        )}
      </div>

      <div className="flex items-center justify-end border-t border-[var(--color-border)] px-5 py-4">
        <button
          onClick={onCreate}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
        >
          <Plus className="h-4 w-4" />
          New Knowledge File
        </button>
      </div>
    </>
  );
}

function TreeNodes({
  nodes,
  depth,
  byPath,
  onEdit,
  onDelete,
}: {
  nodes: KnowledgeTreeNode[];
  depth: number;
  byPath: Map<string, KnowledgeFile>;
  onEdit: (f: KnowledgeFile) => void;
  onDelete: (path: string) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) =>
        node.type === "dir" ? (
          <DirNode key={`d:${node.name}:${depth}`} node={node} depth={depth} byPath={byPath} onEdit={onEdit} onDelete={onDelete} />
        ) : (
          <FileRow
            key={`f:${node.path}`}
            file={byPath.get(node.path!)!}
            name={node.name}
            depth={depth}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        ),
      )}
    </ul>
  );
}

function DirNode({
  node,
  depth,
  byPath,
  onEdit,
  onDelete,
}: {
  node: KnowledgeTreeNode;
  depth: number;
  byPath: Map<string, KnowledgeFile>;
  onEdit: (f: KnowledgeFile) => void;
  onDelete: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <li>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-[var(--color-fg)] transition hover:bg-[var(--color-bg-elev)]"
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
      >
        <ChevronRight className={cn("h-3.5 w-3.5 text-[var(--color-muted)] transition-transform", open && "rotate-90")} />
        {open ? (
          <FolderOpen className="h-3.5 w-3.5 text-[var(--color-accent-2)]" />
        ) : (
          <FolderClosed className="h-3.5 w-3.5 text-[var(--color-accent-2)]" />
        )}
        <span className="font-medium">{node.name}</span>
      </button>
      {open && (
        <TreeNodes nodes={node.children} depth={depth + 1} byPath={byPath} onEdit={onEdit} onDelete={onDelete} />
      )}
    </li>
  );
}

function FileRow({
  file,
  name,
  depth,
  onEdit,
  onDelete,
}: {
  file: KnowledgeFile;
  name: string;
  depth: number;
  onEdit: (f: KnowledgeFile) => void;
  onDelete: (path: string) => void;
}) {
  return (
    <li className="group flex items-center gap-2 rounded-md px-1.5 py-1 transition hover:bg-[var(--color-bg-elev)]">
      <div className="flex min-w-0 flex-1 items-center gap-1.5" style={{ paddingLeft: `${depth * 14 + 6}px` }}>
        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
        <button onClick={() => onEdit(file)} className="min-w-0 flex-1 truncate text-left font-mono text-sm">
          {name}
        </button>
        <span className="shrink-0 text-[10px] text-[var(--color-muted)]">{file.content.length} chars</span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
        <button
          onClick={() => onEdit(file)}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--color-muted)] transition hover:bg-[var(--color-bg-elev2)] hover:text-[var(--color-fg)]"
          title="Edit"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={() => onDelete(file.path)}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--color-muted)] transition hover:bg-red-500/10 hover:text-red-300"
          title="Delete"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}

// ---- Editor ----------------------------------------------------------------

function KnowledgeEditor({
  draft,
  setDraft,
  error,
  onSave,
}: {
  draft: Draft;
  setDraft: React.Dispatch<React.SetStateAction<Draft | null>>;
  error: string | null;
  onSave: () => void;
}) {
  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const chars = draft.content.length;

  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <Field label="File path">
          <input
            type="text"
            value={draft.path}
            onChange={(e) => patch({ path: e.target.value })}
            placeholder="e.g. docs/api.md or notes.md"
            className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2 font-mono text-sm outline-none focus:border-[var(--color-accent)]/50"
          />
          <span className="mt-1 block text-[10px] text-[var(--color-muted)]">
            Stored under <code>{KNOWLEDGE_ROOT}</code>. Use a nested path like{" "}
            <code>docs/api.md</code> to create folders.
          </span>
        </Field>

        <Field label="Content" hint={`${chars} chars`}>
          <textarea
            value={draft.content}
            onChange={(e) => patch({ content: e.target.value })}
            placeholder="The knowledge to store — docs, notes, reference material…"
            rows={16}
            className="w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2 font-mono text-xs leading-relaxed outline-none focus:border-[var(--color-accent)]/50"
          />
        </Field>

        {error && <p className="text-xs text-red-300">{error}</p>}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] px-5 py-4">
        <button
          onClick={onSave}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
        >
          <Check className="h-4 w-4" />
          Save
        </button>
      </div>
    </>
  );
}

// ---- Upload tab ------------------------------------------------------------

function KnowledgeUpload({ onDone }: { onDone: () => void }) {
  const addKnowledgeFiles = useStore((s) => s.addKnowledgeFiles);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: number; skipped: string[] } | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    setResult(null);
    const files: KnowledgeFile[] = [];
    const skipped: string[] = [];
    for (const file of Array.from(fileList)) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      const rawPath = rel && rel.length > 0 ? rel : file.name;
      const path = normalizeKnowledgePath(rawPath);
      if (!path) {
        skipped.push(file.name);
        continue;
      }
      const text = await readTextFile(file);
      if (text === null) {
        skipped.push(rawPath);
        continue;
      }
      files.push({ path, content: text });
    }
    const added = addKnowledgeFiles(files);
    setResult({ added, skipped });
    setBusy(false);
    if (fileInput.current) fileInput.current.value = "";
    if (folderInput.current) folderInput.current.value = "";
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      <p className="mb-4 text-xs text-[var(--color-muted)]">
        Upload individual files or a whole folder. Text files (Markdown, code, JSON, txt, etc.) are
        converted into knowledge files, preserving their folder structure. Binary files and files
        over 5&nbsp;MB are skipped.
      </p>

      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        // @ts-expect-error non-standard but widely supported directory upload attributes
        webkitdirectory=""
        directory=""
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          disabled={busy}
          onClick={() => fileInput.current?.click()}
          className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--color-border)] p-6 text-center transition hover:border-[var(--color-accent)]/60 hover:bg-[var(--color-bg-elev2)]/50 disabled:opacity-50"
        >
          <Upload className="h-6 w-6 text-[var(--color-accent)]" />
          <span className="text-sm font-medium">Upload files</span>
          <span className="text-[10px] text-[var(--color-muted)]">Select one or more files</span>
        </button>
        <button
          disabled={busy}
          onClick={() => folderInput.current?.click()}
          className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--color-border)] p-6 text-center transition hover:border-[var(--color-accent)]/60 hover:bg-[var(--color-bg-elev2)]/50 disabled:opacity-50"
        >
          <FolderUp className="h-6 w-6 text-[var(--color-accent)]" />
          <span className="text-sm font-medium">Upload folder</span>
          <span className="text-[10px] text-[var(--color-muted)]">Preserves folder structure</span>
        </button>
      </div>

      {busy && (
        <div className="mt-4 flex items-center gap-2 text-xs text-[var(--color-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading files…
        </div>
      )}

      {result && (
        <div className="mt-4 space-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)]/60 p-3 text-xs">
          <p className="font-medium text-[var(--color-fg)]">
            Added {result.added} knowledge file{result.added === 1 ? "" : "s"}.
          </p>
          {result.skipped.length > 0 && (
            <div className="text-[var(--color-muted)]">
              Skipped {result.skipped.length} (binary or too large):{" "}
              <span className="font-mono">{result.skipped.slice(0, 8).join(", ")}</span>
              {result.skipped.length > 8 ? "…" : ""}
            </div>
          )}
          {result.added > 0 && (
            <button
              onClick={onDone}
              className="mt-1 inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline"
            >
              View files <ChevronRight className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---- URLs tab --------------------------------------------------------------

interface HeaderPair {
  key: string;
  value: string;
}

function KnowledgeUrls({ onDone }: { onDone: () => void }) {
  const addKnowledgeFiles = useStore((s) => s.addKnowledgeFiles);

  const [mode, setMode] = useState<"url" | "curl">("url");
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState("GET");
  const [curl, setCurl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyHeader, setApiKeyHeader] = useState("Authorization");
  const [headers, setHeaders] = useState<HeaderPair[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetched, setFetched] = useState<{ content: string; status: number; url: string } | null>(null);
  const [savePath, setSavePath] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  const doFetch = async () => {
    setError(null);
    setSaved(null);
    setFetched(null);
    if (mode === "url" && !url.trim()) return setError("Enter a URL to fetch.");
    if (mode === "curl" && !curl.trim()) return setError("Paste a curl command to run.");
    setFetching(true);
    try {
      const headerObj: Record<string, string> = {};
      for (const h of headers) if (h.key.trim()) headerObj[h.key.trim()] = h.value;
      const res = await fetchKnowledgeUrl(
        mode === "curl"
          ? { curl, api_key: apiKey || undefined, api_key_header: apiKeyHeader || undefined }
          : {
              url: url.trim(),
              method,
              headers: Object.keys(headerObj).length ? headerObj : undefined,
              api_key: apiKey || undefined,
              api_key_header: apiKeyHeader || undefined,
            },
      );
      setFetched({ content: res.content, status: res.status, url: res.url });
      // Suggest a filename from the URL path.
      if (!savePath) setSavePath(suggestPath(res.url || url));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  };

  const doSave = () => {
    if (!fetched) return;
    const path = normalizeKnowledgePath(savePath);
    if (!path) return setError("Enter a valid file name (e.g. docs/docs.md).");
    addKnowledgeFiles([{ path, content: fetched.content }]);
    setSaved(path);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      <p className="mb-4 text-xs text-[var(--color-muted)]">
        Fetch documentation or API content from a URL, review the result, then save it as a knowledge
        file. Unlike the other methods, you fetch first and convert to knowledge afterwards. Custom
        headers, an API key, or a full <code>curl</code> command are optional.
      </p>

      <div className="mb-3 flex items-center gap-1">
        <TabButton active={mode === "url"} onClick={() => setMode("url")} icon={Link2}>
          URL
        </TabButton>
        <TabButton active={mode === "curl"} onClick={() => setMode("curl")} icon={FileText}>
          curl
        </TabButton>
      </div>

      {mode === "url" ? (
        <div className="space-y-3">
          <div className="flex gap-2">
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-2 py-2 text-sm outline-none focus:border-[var(--color-accent)]/50"
            >
              <option>GET</option>
              <option>POST</option>
            </select>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://docs.example.com/api"
              className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2 font-mono text-sm outline-none focus:border-[var(--color-accent)]/50"
            />
          </div>

          <button
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-[10px] text-[var(--color-muted)] hover:text-[var(--color-fg)]"
          >
            {showAdvanced ? "Hide" : "Show"} headers & API key (optional)
          </button>

          {showAdvanced && (
            <div className="space-y-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)]/40 p-3">
              <div>
                <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-muted)]">
                  API key (optional)
                </div>
                <div className="flex gap-2">
                  <input
                    value={apiKeyHeader}
                    onChange={(e) => setApiKeyHeader(e.target.value)}
                    placeholder="Header name"
                    className="w-40 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev)] px-2 py-1.5 font-mono text-xs outline-none focus:border-[var(--color-accent)]/50"
                  />
                  <input
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="key value (sent as Bearer when header is Authorization)"
                    type="password"
                    className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev)] px-2 py-1.5 font-mono text-xs outline-none focus:border-[var(--color-accent)]/50"
                  />
                </div>
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wide text-[var(--color-muted)]">
                  Custom headers (optional)
                  <button
                    onClick={() => setHeaders((h) => [...h, { key: "", value: "" }])}
                    className="text-[var(--color-accent)] hover:underline"
                  >
                    + Add
                  </button>
                </div>
                <div className="space-y-1.5">
                  {headers.map((h, i) => (
                    <div key={i} className="flex gap-2">
                      <input
                        value={h.key}
                        onChange={(e) =>
                          setHeaders((prev) => prev.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                        }
                        placeholder="Header"
                        className="w-40 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev)] px-2 py-1.5 font-mono text-xs outline-none focus:border-[var(--color-accent)]/50"
                      />
                      <input
                        value={h.value}
                        onChange={(e) =>
                          setHeaders((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                        }
                        placeholder="Value"
                        className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev)] px-2 py-1.5 font-mono text-xs outline-none focus:border-[var(--color-accent)]/50"
                      />
                      <button
                        onClick={() => setHeaders((prev) => prev.filter((_, j) => j !== i))}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--color-muted)] hover:bg-red-500/10 hover:text-red-300"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <textarea
            value={curl}
            onChange={(e) => setCurl(e.target.value)}
            placeholder={`curl 'https://api.example.com/docs' -H 'Accept: text/html'`}
            rows={5}
            className="w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2 font-mono text-xs leading-relaxed outline-none focus:border-[var(--color-accent)]/50"
          />
          <p className="text-[10px] text-[var(--color-muted)]">
            The URL and <code>-H</code> headers are parsed from the command and fetched by the
            backend scraper.
          </p>
        </div>
      )}

      <div className="mt-4 flex items-center gap-3">
        <button
          onClick={doFetch}
          disabled={fetching}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
          {fetching ? "Fetching…" : "Fetch"}
        </button>
        {fetched && (
          <span className="text-xs text-[var(--color-muted)]">
            Status {fetched.status} · {fetched.content.length.toLocaleString()} chars
          </span>
        )}
      </div>

      {error && <p className="mt-3 text-xs text-red-300">{error}</p>}

      {fetched && (
        <div className="mt-4 space-y-3">
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              Fetched content preview
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)]/60 p-3 font-mono text-[11px] leading-relaxed text-[var(--color-fg)]">
              {fetched.content.slice(0, 20000) || "(empty response)"}
              {fetched.content.length > 20000 ? "\n…(truncated in preview; full content will be saved)" : ""}
            </pre>
          </div>
          <div className="flex items-end gap-2">
            <label className="flex-1">
              <span className="mb-1 block text-[10px] font-medium text-[var(--color-muted)]">
                Save as (path under {KNOWLEDGE_ROOT})
              </span>
              <input
                value={savePath}
                onChange={(e) => setSavePath(e.target.value)}
                placeholder="docs/docs.md"
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elev2)] px-3 py-2 font-mono text-sm outline-none focus:border-[var(--color-accent)]/50"
              />
            </label>
            <button
              onClick={doSave}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
            >
              <Check className="h-4 w-4" />
              Save
            </button>
          </div>
          {saved && (
            <div className="flex items-center gap-2 text-xs text-emerald-300">
              <Check className="h-3.5 w-3.5" />
              Saved as <span className="font-mono">{KNOWLEDGE_ROOT}{saved}</span>.
              <button onClick={onDone} className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline">
                View files <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Suggest a knowledge file path from a fetched URL (e.g. host + last path segment as .md). */
function suggestPath(raw: string): string {
  try {
    const u = new URL(raw);
    const segments = u.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "index";
    const base = last.replace(/\.[a-z0-9]+$/i, "") || "index";
    return `${u.hostname.replace(/^www\./, "")}/${base}.md`;
  } catch {
    return "fetched/page.md";
  }
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center justify-between">
        <span className="text-xs font-medium text-[var(--color-muted)]">{label}</span>
        {hint && <span className="text-[10px] text-[var(--color-muted)]">{hint}</span>}
      </span>
      {children}
    </label>
  );
}
