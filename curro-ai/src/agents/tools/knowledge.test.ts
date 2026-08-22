import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ToolRegistry } from "./registry.js";
import { knowledgeTool, KNOWLEDGE_OPERATIONS } from "./knowledge.js";
import {
  createKnowledgeRuntime,
  normalizeKnowledgeFiles,
  normalizeKnowledgePath,
} from "../knowledge.js";
import type { KnowledgeFile, ToolContext } from "./types.js";

describe("knowledge tool", () => {
  const registry = new ToolRegistry().registerAll([knowledgeTool]);

  function ctxFor(initial: KnowledgeFile[] = []) {
    const runtime = createKnowledgeRuntime(initial);
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const ctx: ToolContext = {
      workspaceRoot: "/workspace",
      shellTimeoutMs: 10_000,
      knowledge: runtime,
      emit: (event, data) => events.push({ event, data }),
    };
    return { ctx, events, runtime };
  }

  it("is registered and selectable by the LLM with the documented schema", () => {
    assert.ok(registry.has("knowledge"));
    const schema = registry.schemas.find((s) => s.function.name === "knowledge");
    assert.ok(schema, "knowledge must appear in the OpenAI tools array");
    const props = schema!.function.parameters.properties as Record<string, unknown>;
    for (const key of [
      "operation",
      "query",
      "knowledge_path",
      "content",
      "old_str",
      "new_str",
      "limit",
      "offset",
      "return_line_number",
    ]) {
      assert.ok(props[key], `schema missing property ${key}`);
    }
    const required = schema!.function.parameters.required as string[];
    assert.deepEqual(required, ["operation"]);
  });

  it("exposes exactly the six documented operations", () => {
    assert.deepEqual(
      [...KNOWLEDGE_OPERATIONS],
      [
        "knowledge_search",
        "knowledge_read",
        "knowledge_edit",
        "knowledge_create",
        "knowledge_list",
        "knowledge_delete",
      ],
    );
  });

  it("starts with NO default knowledge files", async () => {
    const { ctx, runtime } = ctxFor();
    assert.equal(runtime.hasKnowledge(), false);
    const result = await registry.execute("knowledge", { operation: "knowledge_list" }, ctx);
    assert.equal(result.ok, true);
    const data = result.data as { count: number; files: unknown[] };
    assert.equal(data.count, 0);
    assert.equal(data.files.length, 0);
  });

  it("creates a knowledge file, emits knowledge_updated, and reads it back", async () => {
    const { ctx, events } = ctxFor();
    const create = await registry.execute(
      "knowledge",
      { operation: "knowledge_create", knowledge_path: "docs/api.md", content: "# API\nUse GET /users" },
      ctx,
    );
    assert.equal(create.ok, true);
    assert.equal((create.data as { created: boolean }).created, true);
    assert.equal(events.at(-1)!.event, "knowledge_updated");

    const read = await registry.execute(
      "knowledge",
      { operation: "knowledge_read", knowledge_path: "docs/api.md" },
      ctx,
    );
    assert.equal(read.ok, true);
    assert.equal((read.data as { content: string }).content, "# API\nUse GET /users");
  });

  it("rejects creating a file that already exists", async () => {
    const { ctx } = ctxFor([{ path: "notes.md", content: "hello" }]);
    const result = await registry.execute(
      "knowledge",
      { operation: "knowledge_create", knowledge_path: "notes.md", content: "again" },
      ctx,
    );
    assert.equal(result.ok, false);
    assert.equal(result.error!.code, "knowledge_already_exists");
  });

  it("edits a file with exact old_str -> new_str replacement", async () => {
    const { ctx } = ctxFor([{ path: "notes.md", content: "The sky is red." }]);
    const edit = await registry.execute(
      "knowledge",
      { operation: "knowledge_edit", knowledge_path: "notes.md", old_str: "red", new_str: "blue" },
      ctx,
    );
    assert.equal(edit.ok, true);
    const read = await registry.execute(
      "knowledge",
      { operation: "knowledge_read", knowledge_path: "notes.md" },
      ctx,
    );
    assert.equal((read.data as { content: string }).content, "The sky is blue.");
  });

  it("fails an edit when old_str is not found or not unique", async () => {
    const { ctx } = ctxFor([{ path: "notes.md", content: "aa bb aa" }]);
    const notFound = await registry.execute(
      "knowledge",
      { operation: "knowledge_edit", knowledge_path: "notes.md", old_str: "zz", new_str: "x" },
      ctx,
    );
    assert.equal(notFound.ok, false);
    assert.equal(notFound.error!.code, "knowledge_old_str_not_found");

    const notUnique = await registry.execute(
      "knowledge",
      { operation: "knowledge_edit", knowledge_path: "notes.md", old_str: "aa", new_str: "x" },
      ctx,
    );
    assert.equal(notUnique.ok, false);
    assert.equal(notUnique.error!.code, "knowledge_old_str_not_unique");
  });

  it("deletes a knowledge file and emits knowledge_updated", async () => {
    const { ctx, events } = ctxFor([{ path: "notes.md", content: "hi" }]);
    const del = await registry.execute(
      "knowledge",
      { operation: "knowledge_delete", knowledge_path: "notes.md" },
      ctx,
    );
    assert.equal(del.ok, true);
    assert.equal((del.data as { deleted: boolean }).deleted, true);
    assert.equal(events.at(-1)!.event, "knowledge_updated");

    const list = await registry.execute("knowledge", { operation: "knowledge_list" }, ctx);
    assert.equal((list.data as { count: number }).count, 0);
  });

  it("returns a not_found error for reads/deletes on missing files", async () => {
    const { ctx } = ctxFor();
    const read = await registry.execute(
      "knowledge",
      { operation: "knowledge_read", knowledge_path: "missing.md" },
      ctx,
    );
    assert.equal(read.ok, false);
    assert.equal(read.error!.code, "knowledge_not_found");
  });

  it("searches and reports only file paths + line numbers where the query is found", async () => {
    const { ctx } = ctxFor([
      { path: "a.md", content: "alpha\nbeta gamma\nDelta" },
      { path: "b.md", content: "nothing here\njust beta again" },
      { path: "c.md", content: "unrelated" },
    ]);
    const result = await registry.execute(
      "knowledge",
      { operation: "knowledge_search", query: "beta" },
      ctx,
    );
    assert.equal(result.ok, true);
    const data = result.data as {
      file_count: number;
      matches: Array<{ path: string; line_numbers: number[] }>;
    };
    assert.equal(data.file_count, 2);
    const byPath = Object.fromEntries(data.matches.map((m) => [m.path, m.line_numbers]));
    assert.deepEqual(byPath["a.md"], [2]);
    assert.deepEqual(byPath["b.md"], [2]);
    assert.equal(byPath["c.md"], undefined);
  });

  it("search is case-insensitive and returns empty when nothing matches", async () => {
    const { ctx } = ctxFor([{ path: "a.md", content: "Hello World" }]);
    const hit = await registry.execute(
      "knowledge",
      { operation: "knowledge_search", query: "hello" },
      ctx,
    );
    assert.equal((hit.data as { file_count: number }).file_count, 1);

    const miss = await registry.execute(
      "knowledge",
      { operation: "knowledge_search", query: "zzz" },
      ctx,
    );
    assert.equal(miss.ok, true);
    assert.equal((miss.data as { file_count: number }).file_count, 0);
  });

  it("reads with offset/limit and return_line_number in cat -n style", async () => {
    const content = ["one", "two", "three", "four", "five"].join("\n");
    const { ctx } = ctxFor([{ path: "big.md", content }]);
    const result = await registry.execute(
      "knowledge",
      {
        operation: "knowledge_read",
        knowledge_path: "big.md",
        offset: 2,
        limit: 2,
        return_line_number: true,
      },
      ctx,
    );
    assert.equal(result.ok, true);
    const data = result.data as { content: string; first_line: number; last_line: number; truncated: boolean };
    assert.equal(data.first_line, 2);
    assert.equal(data.last_line, 3);
    assert.equal(data.truncated, true);
    assert.match(data.content, /^\s+2\ttwo\n\s+3\tthree$/);
  });

  it("requires the right field per operation", async () => {
    const { ctx } = ctxFor();
    const noQuery = await registry.execute("knowledge", { operation: "knowledge_search" }, ctx);
    assert.equal(noQuery.error!.code, "knowledge_missing_field");
    assert.equal((noQuery.error as unknown as { missing_field: string }).missing_field, "query");

    const noPath = await registry.execute("knowledge", { operation: "knowledge_create", content: "x" }, ctx);
    assert.equal((noPath.error as unknown as { missing_field: string }).missing_field, "knowledge_path");
  });

  it("rejects path traversal and reports unavailable when no runtime is present", async () => {
    const bad = normalizeKnowledgePath("../secrets.md");
    assert.ok(bad.error);

    const ok = normalizeKnowledgePath("/knowledge/docs/api.md");
    assert.equal(ok.path, "docs/api.md");

    const registry2 = new ToolRegistry().registerAll([knowledgeTool]);
    const result = await registry2.execute(
      "knowledge",
      { operation: "knowledge_list" },
      { workspaceRoot: "/workspace", shellTimeoutMs: 1000 } as ToolContext,
    );
    assert.equal(result.ok, false);
    assert.equal(result.error!.code, "knowledge_unavailable");
  });

  it("normalizeKnowledgeFiles drops invalid/duplicate entries and never adds defaults", () => {
    const files = normalizeKnowledgeFiles([
      { path: "a.md", content: "1" },
      { path: "/knowledge/a.md", content: "dup" },
      { path: "../bad.md", content: "x" },
      { path: "", content: "y" },
      "not an object",
      { path: "sub/b.md", content: "2" },
    ]);
    assert.deepEqual(
      files.map((f) => f.path).sort(),
      ["a.md", "sub/b.md"],
    );
    assert.equal(normalizeKnowledgeFiles(null).length, 0);
    assert.equal(normalizeKnowledgeFiles(undefined).length, 0);
  });
});
