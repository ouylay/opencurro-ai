import { z } from "zod";
import { defineTool, type ToolContext, type ToolResult } from "./types.js";
import { KNOWLEDGE_ROOT } from "../knowledge.js";

/** The six operations the single `knowledge` tool multiplexes over. */
export const KNOWLEDGE_OPERATIONS = [
  "knowledge_search",
  "knowledge_read",
  "knowledge_edit",
  "knowledge_create",
  "knowledge_list",
  "knowledge_delete",
] as const;

/**
 * Lenient boolean accepted by `return_line_number`. Native tool calling normally passes a real
 * JSON boolean, but some models emit the strings "true"/"false"; both are accepted.
 */
const returnLineNumberSchema = z
  .preprocess(
    (value) => (value === "true" ? true : value === "false" ? false : value),
    z.boolean(),
  )
  .optional();

const schema = z
  .object({
    operation: z
      .enum(KNOWLEDGE_OPERATIONS)
      .describe(
        "Select the knowledge operation to perform. Use knowledge_search to find relevant knowledge " +
          "when the file path is unknown. Use knowledge_read to inspect an existing knowledge file. " +
          "Use knowledge_edit to modify an existing file with an exact old_str → new_str replacement. " +
          "Use knowledge_create to create a new knowledge file. Use knowledge_list to discover " +
          "available knowledge files and their paths. Use knowledge_delete to permanently remove a " +
          "knowledge file.",
      ),
    query: z
      .string()
      .optional()
      .describe(
        "Search terms describing the knowledge you need to find. Use this only with " +
          "knowledge_search. Describe the information you are looking for rather than guessing a file " +
          "path. The search should be used when you do not know which knowledge file contains the " +
          "required information. Do not use this parameter for reading a known file.",
      ),
    knowledge_path: z
      .string()
      .optional()
      .describe(
        "Path of the knowledge file to operate on. Use this with knowledge_read, knowledge_edit, " +
          "knowledge_create, and knowledge_delete. The path must identify the knowledge file within " +
          "the knowledge filesystem. When the correct path is unknown, use knowledge_search or " +
          "knowledge_list first. Do not invent a path when an existing knowledge file should be found.",
      ),
    content: z
      .string()
      .optional()
      .describe(
        "Complete content to write when creating a new knowledge file. Use this only with " +
          "knowledge_create. Store durable, useful information that belongs in long-term knowledge. " +
          "Do not use knowledge_create to duplicate an existing knowledge file; update the existing " +
          "file with knowledge_edit instead. The content should be the actual knowledge to persist, " +
          "not an explanation of the tool operation.",
      ),
    old_str: z
      .string()
      .optional()
      .describe(
        "The exact existing text that must be replaced when using knowledge_edit. The value must " +
          "match the current file content exactly, including spelling, capitalization, whitespace, " +
          "and punctuation. Do not use an approximate or partial guess when an exact match is " +
          "required. If you do not know the current content, use knowledge_read first. Only use this " +
          "parameter with knowledge_edit.",
      ),
    new_str: z
      .string()
      .optional()
      .describe(
        "The replacement text for old_str when using knowledge_edit. The tool will replace the exact " +
          "old_str with this value. Use this to make a precise update while preserving the rest of " +
          "the knowledge file. If the intention is to remove old_str entirely, use an empty string. " +
          "Only use this parameter with knowledge_edit.",
      ),
    limit: z
      .coerce
      .number()
      .int("limit must be an integer")
      .min(1, "limit must be 1 or greater")
      .optional()
      .describe(
        "Optional maximum number of lines to return when reading a knowledge file. Use this with " +
          "knowledge_read when the file is large or when only a specific section is needed. Must be 1 " +
          "or greater. If omitted, the tool reads up to its default maximum. Combine with offset to " +
          "read a specific range of lines. Do not use a small limit when the full relevant context " +
          "is required.",
      ),
    offset: z
      .coerce
      .number()
      .int("offset must be an integer")
      .min(1, "offset must be 1 or greater")
      .optional()
      .describe(
        "Optional 1-based line number from which knowledge_read should begin returning content. Use " +
          "this with limit to inspect a specific section of a large knowledge file. Must be 1 or " +
          "greater. If omitted, reading starts from line 1. For example, offset=101 with limit=50 " +
          "reads lines 101–150. Use the returned content and line numbers to continue reading large " +
          "files incrementally.",
      ),
    return_line_number: returnLineNumberSchema.describe(
      "Controls whether knowledge_read prefixes each returned line with its line number. Set to true " +
        "when you need precise line references, especially before performing an exact knowledge_edit. " +
        "When true, lines are rendered in cat -n style with the line number followed by two spaces " +
        "and the content. Set to false, or omit the parameter, when raw knowledge content is " +
        "preferred. Default: false.",
    ),
  })
  .strict();

type KnowledgeArgs = z.infer<typeof schema>;

/** Short, human-friendly UI label for the tool chip, tolerant of partial args. */
function knowledgeLabel(args: KnowledgeArgs): string {
  const op = args.operation;
  const short = op ? op.replace(/^knowledge_/, "") : "knowledge";
  const pretty = short.charAt(0).toUpperCase() + short.slice(1);
  if (op === "knowledge_list") return "Knowledge: list";
  if (op === "knowledge_search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    return query ? `Knowledge: search "${query}"` : "Knowledge: search";
  }
  const path =
    typeof args.knowledge_path === "string" && args.knowledge_path.trim().length > 0
      ? args.knowledge_path.trim()
      : "";
  return path ? `Knowledge: ${short} ${path}` : `Knowledge: ${pretty}`;
}

/**
 * Persistent knowledge management tool. A single tool that multiplexes over six operations
 * (knowledge_search / knowledge_read / knowledge_edit / knowledge_create / knowledge_list /
 * knowledge_delete) so the agent can discover, retrieve, create, update, and remove durable
 * reference files the user maintains. Knowledge lives under the /knowledge/ directory in the user's
 * browser (localStorage) and, unlike memory, has no pre-added files and no character limits.
 */
export const knowledgeTool = defineTool({
  name: "knowledge",
  description:
    "Manage the agent's persistent long-term knowledge stored as files. Use this tool whenever " +
    "information needs to be discovered, retrieved, created, updated, listed, or removed from the " +
    "knowledge system. Knowledge is intended for durable information that should remain available " +
    "across tasks and conversations. Choose exactly one operation for each call. First discover the " +
    "appropriate knowledge file with knowledge_search or knowledge_list when its path is unknown. " +
    "Use knowledge_read when you need the actual contents of a known knowledge file. Use " +
    "knowledge_edit to make a targeted change to an existing file using exact string replacement. " +
    "Use knowledge_create only when a new knowledge file is needed. Use knowledge_delete only when " +
    "an existing knowledge file should be permanently removed. For large files, use knowledge_read " +
    "with limit and offset to read the file incrementally instead of requesting unnecessary content. " +
    "When editing, read the relevant file first when necessary so that old_str exactly matches the " +
    "current file content. Knowledge files live under the " + KNOWLEDGE_ROOT + " directory and are " +
    "stored only in the user's browser. Operations: knowledge_search (find files + line numbers " +
    "where a query appears), knowledge_list (discover all files + their paths), knowledge_read (load " +
    "a file's contents by exact path, with optional offset/limit/return_line_number), " +
    "knowledge_create (create a NEW file — fails if it already exists), knowledge_edit (exact-match " +
    "old_str -> new_str replacement), knowledge_delete (permanently remove a file).",
  schema,
  label: knowledgeLabel,
  async execute(args: KnowledgeArgs, ctx: ToolContext): Promise<ToolResult> {
    const knowledge = ctx.knowledge;
    if (!knowledge) {
      return {
        ok: false,
        error: {
          code: "knowledge_unavailable",
          message:
            "The knowledge tool is not available in this context (knowledge is only accessible to " +
            "the main agent, not sub-agents).",
        },
      };
    }

    try {
      switch (args.operation) {
        case "knowledge_list":
          return knowledge.list();

        case "knowledge_search": {
          if (!isNonEmpty(args.query)) return missingField("query", "knowledge_search");
          return knowledge.search(args.query);
        }

        case "knowledge_read": {
          if (!isNonEmpty(args.knowledge_path)) return missingField("knowledge_path", "knowledge_read");
          return knowledge.read(args.knowledge_path, {
            limit: args.limit,
            offset: args.offset,
            returnLineNumber: args.return_line_number === true,
          });
        }

        case "knowledge_create": {
          if (!isNonEmpty(args.knowledge_path)) return missingField("knowledge_path", "knowledge_create");
          if (typeof args.content !== "string") return missingField("content", "knowledge_create");
          return knowledge.create(args.knowledge_path, args.content, ctx);
        }

        case "knowledge_edit": {
          if (!isNonEmpty(args.knowledge_path)) return missingField("knowledge_path", "knowledge_edit");
          if (!isNonEmpty(args.old_str)) return missingField("old_str", "knowledge_edit");
          return knowledge.edit(args.knowledge_path, args.old_str, args.new_str ?? "", ctx);
        }

        case "knowledge_delete": {
          if (!isNonEmpty(args.knowledge_path)) return missingField("knowledge_path", "knowledge_delete");
          return knowledge.remove(args.knowledge_path, ctx);
        }

        default:
          return {
            ok: false,
            error: {
              code: "knowledge_unknown_operation",
              message: `Unknown knowledge operation. Use one of: ${KNOWLEDGE_OPERATIONS.join(", ")}.`,
            },
          };
      }
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "knowledge_operation_failed",
          message: `Knowledge operation failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
  },
});

function isNonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Structured error telling the model exactly which field a chosen operation still needs. */
function missingField(field: string, operation: string): ToolResult {
  return {
    ok: false,
    error: {
      code: "knowledge_missing_field",
      message: `The "${operation}" operation requires a non-empty \`${field}\`. Knowledge files live under ${KNOWLEDGE_ROOT}.`,
      operation,
      missing_field: field,
    },
  };
}
