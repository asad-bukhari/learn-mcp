import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const noteId = z.uuid({
  error: "Use a valid note UUID from create_note or list_notes.",
}).describe("The UUID returned when the note was created.");
const category = z.enum(["call", "meeting", "follow_up", "general"]);
const inputCategory = z.enum(["call", "meeting", "follow_up", "general"], {
  error: "Choose call, meeting, follow_up, or general for category.",
});
const noteSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  body: z.string(),
  category,
  createdAt: z.string(),
});
type Note = z.infer<typeof noteSchema>;

function result<T extends Record<string, unknown>>(data: T, summary: string) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  };
}

function missingNote(id: string) {
  return {
    isError: true,
    structuredContent: { error: "note_not_found", id },
    content: [{
      type: "text" as const,
      text: `Note ${id} was not found. Use list_notes to find an existing note ID.`,
    }],
  };
}

function pageError() {
  return {
    isError: true,
    structuredContent: { error: "page_unavailable" },
    content: [{
      type: "text" as const,
      text: "Could not load this page. Retry, or omit cursor to start again with list_notes.",
    }],
  };
}

async function readNote(id: string): Promise<Note | null> {
  const value = await env.NOTES.get(`note:${id}`);
  return value === null ? null : noteSchema.parse(JSON.parse(value));
}

function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  server.registerTool("list_notes", {
    description: "List account notes in pages. Use to browse notes or find an ID for get_note or delete_note. Pass the returned cursor to continue.",
    inputSchema: z.object({
      limit: z.number({ error: "Use a whole-number limit from 1 to 50." })
        .int("Use a whole-number limit from 1 to 50.")
        .min(1, "Use a limit from 1 to 50.").max(50, "Use a limit from 1 to 50.")
        .default(20).describe("Maximum notes per page, from 1 to 50."),
      cursor: z.string({ error: "Use the nextCursor returned by list_notes, or omit cursor." })
        .min(1, "Omit cursor for the first page.").max(2048, "Use the nextCursor returned by list_notes.")
        .optional().describe("Pagination cursor from the previous list_notes result."),
    }),
    outputSchema: z.object({ notes: z.array(noteSchema), nextCursor: z.string().nullable() }),
    annotations: { readOnlyHint: true },
  }, async ({ limit, cursor }) => {
    let page: KVNamespaceListResult<unknown, string>;
    try {
      page = await env.NOTES.list({ prefix: "note:", limit, cursor });
    } catch {
      return pageError();
    }
    const notes = (await Promise.all(page.keys.map(({ name }) =>
      readNote(name.slice("note:".length)),
    ))).filter((note): note is Note => note !== null);
    return result(
      { notes, nextCursor: page.list_complete ? null : page.cursor },
      `Returned ${notes.length} note(s).${page.list_complete ? "" : " More pages are available."}`,
    );
  });

  server.registerTool("get_note", {
    description: "Retrieve one account note by its UUID. Use when the user wants the full details of a specific note.",
    inputSchema: z.object({ id: noteId }),
    outputSchema: noteSchema,
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const note = await readNote(id);
    return note ? result(note, `Retrieved note “${note.title}”.`) : missingNote(id);
  });

  server.registerTool("create_note", {
    description: "Create an account note for a sales interaction or follow-up. Use when the user asks to save a new note. Returns the new note and its ID.",
    inputSchema: z.object({
      title: z.string({ error: "Provide a text title of 1–120 characters." }).trim()
        .min(1, "Provide a nonempty title.").max(120, "Shorten the title to 120 characters or fewer.")
        .describe("Short title for the account note."),
      body: z.string({ error: "Provide note details as text, up to 4000 characters." }).trim()
        .min(1, "Provide nonempty note details.").max(4000, "Shorten the body to 4000 characters or fewer.")
        .describe("Details of the interaction or follow-up."),
      category: inputCategory.describe("Type of note, such as call, meeting, follow_up or general."),
    }),
    outputSchema: noteSchema,
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ title, body, category }) => {
    const note: Note = {
      id: crypto.randomUUID(),
      title, body, category,
      createdAt: new Date().toISOString(),
    };
    await env.NOTES.put(`note:${note.id}`, JSON.stringify(note));
    return result(note, `Created note “${note.title}”.`);
  });

  server.registerTool("delete_note", {
    description: "Delete an account note by UUID. Use when the user explicitly requests removal of a specific note. Returns the deleted ID.",
    inputSchema: z.object({ id: noteId }),
    outputSchema: z.object({ deleted: z.literal(true), id: z.uuid() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ id }) => {
    if (!(await readNote(id))) return missingNote(id);
    await env.NOTES.delete(`note:${id}`);
    return result({ deleted: true as const, id }, `Deleted note ${id}.`);
  });

  return server;
}

const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
