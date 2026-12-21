import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  identitySchema,
  listCompanyMembers,
  roleSchema,
  type Identity,
} from "./identity";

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

function notePrefix(identity: Identity) {
  return `org:${identity.orgId}:user:${identity.userId}:note:`;
}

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

async function readNote(identity: Identity, id: string): Promise<Note | null> {
  const value = await env.NOTES.get(`${notePrefix(identity)}${id}`);
  return value === null ? null : noteSchema.parse(JSON.parse(value));
}

async function listEveryNote(identity: Identity): Promise<Note[]> {
  const prefix = notePrefix(identity);
  const notes: Note[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.NOTES.list({ prefix, cursor });
    const pageNotes = await Promise.all(
      page.keys.map(({ name }) => readNote(identity, name.slice(prefix.length))),
    );
    notes.push(...pageNotes.filter((note): note is Note => note !== null));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor !== undefined);
  return notes;
}

function noteAsText(note: Note) {
  return `# ${note.title}\n\nCategory: ${note.category}\nCreated: ${note.createdAt}\n\n${note.body}\n`;
}

async function listNoteResources(identity: Identity) {
  const notes = await listEveryNote(identity);
  return {
    resources: notes.map((note) => ({
      uri: `note://${note.id}`,
      name: note.title,
      title: note.title,
      description: `A ${note.category} account note.`,
      mimeType: "text/markdown",
    })),
  };
}

function identityFromAuthInfo(authInfo: { extra?: Record<string, unknown> } | undefined): Identity {
  const parsed = identitySchema.safeParse(authInfo?.extra?.identity);
  if (!parsed.success) {
    throw new Error("Missing verified identity for MCP request");
  }
  return parsed.data;
}

function createServer(identity: Identity, onNotesChanged: () => void) {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });
  const prefix = notePrefix(identity);

  server.registerTool("list_notes", {
    description: "List your account notes in pages. Use to browse notes or find an ID for get_note or delete_note. Pass the returned cursor to continue.",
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
      page = await env.NOTES.list({ prefix, limit, cursor });
    } catch {
      return pageError();
    }
    const notes = (await Promise.all(page.keys.map(({ name }) =>
      readNote(identity, name.slice(prefix.length)),
    ))).filter((note): note is Note => note !== null);
    return result(
      { notes, nextCursor: page.list_complete ? null : page.cursor },
      `Returned ${notes.length} note(s).${page.list_complete ? "" : " More pages are available."}`,
    );
  });

  server.registerTool("get_note", {
    description: "Retrieve one of your account notes by its UUID. Use when the user wants the full details of a specific note.",
    inputSchema: z.object({ id: noteId }),
    outputSchema: noteSchema,
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const note = await readNote(identity, id);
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
    await env.NOTES.put(`${prefix}${note.id}`, JSON.stringify(note));
    onNotesChanged();
    return result(note, `Created note “${note.title}”.`);
  });

  server.registerTool("delete_note", {
    description: "Delete one of your account notes by UUID. Use when the user explicitly requests removal of a specific note. Returns the deleted ID.",
    inputSchema: z.object({ id: noteId }),
    outputSchema: z.object({ deleted: z.literal(true), id: z.uuid() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ id }) => {
    if (!(await readNote(identity, id))) return missingNote(id);
    await env.NOTES.delete(`${prefix}${id}`);
    onNotesChanged();
    return result({ deleted: true as const, id }, `Deleted note ${id}.`);
  });

  server.registerTool("list_company_members", {
    description: "List the people in your company and their roles. Admin only: callers with the member role get a 403 Forbidden error.",
    inputSchema: z.object({}),
    outputSchema: z.object({
      members: z.array(z.object({
        userId: z.string(),
        name: z.string(),
        email: z.string(),
        role: roleSchema,
      })),
    }),
    annotations: { readOnlyHint: true },
  }, async () => {
    // Role is checked in the handler on every call, using the membership row
    // looked up for this request, not a role frozen into the token.
    if (identity.role !== "admin") {
      return {
        isError: true,
        structuredContent: {
          error: "forbidden",
          requiredRole: "admin",
          yourRole: identity.role,
        },
        content: [{
          type: "text" as const,
          text: "403 Forbidden: only company admins can list company members.",
        }],
      };
    }
    const members = await listCompanyMembers(env.AUTH_DB, identity.orgId);
    return result(
      { members },
      `Returned ${members.length} company member(s).`,
    );
  });

  const promptTag = z.string({ error: "Use a short tag or omit it." }).trim()
    .min(1, "Provide a nonempty tag or omit it.")
    .max(80, "Keep the tag to 80 characters or fewer.")
    .optional()
    .describe("Optional tag or topic to focus the summary on. The model matches it against note titles, bodies and categories.");

  server.registerPrompt("summarize_notes", {
    title: "Summarize notes",
    description: "Summarize account notes, optionally focused on one tag. The model reads the notes with list_notes and note:// resources before writing.",
    argsSchema: z.object({ tag: promptTag }),
  }, ({ tag }) => {
    const focus = tag
      ? `Focus on notes matching ${JSON.stringify(tag)} in their title, body or category. If none match, say so instead of inventing a summary.`
      : "Cover all notes in the summary.";
    return {
      description: "Summarize the account notes using the notes tools and resources.",
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: [
            "Summarize my account notes.",
            "",
            focus,
            "",
            "Use the notes tools and resources: call list_notes to find note IDs, titles and categories, then read each relevant note from its note://{id} resource (or use get_note if the client does not expose resources).",
            "Group the summary into key themes, decisions and follow-ups, and cite the note titles you used. If there are no notes to summarize, say so.",
          ].join("\n"),
        },
      }],
    };
  });

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: () => listNoteResources(identity) }),
    {
      title: "Account note",
      description: "A saved account note. Read it at note://{id}; the list shows each note's URI, title and category.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const parsed = noteId.safeParse(variables.id);
      if (!parsed.success) {
        throw new ResourceNotFoundError(uri.href, "Use note://{id} with a valid note UUID.");
      }
      const note = await readNote(identity, parsed.data);
      if (!note) {
        throw new ResourceNotFoundError(uri.href, `Note ${parsed.data} was not found. Use resources/list to find an existing note URI.`);
      }
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteAsText(note) }],
      };
    },
  );

  return server;
}

export function createNotesHandler() {
  function notifyNotesChanged() {
    handler.notify.resourcesChanged();
  }

  const handler = createMcpHandler(
    (ctx) => createServer(identityFromAuthInfo(ctx.authInfo), notifyNotesChanged),
    { route: "/mcp" },
  );
  return handler;
}
