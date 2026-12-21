import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Register only in a separate demonstration server.
export function registerBadTool(server: McpServer) {
  server.registerTool("do_stuff", {
    inputSchema: z.object({
      value: z.string().optional(),
    }),
  }, async () => {
    const page = await env.NOTES.list({ prefix: "note:", limit: 20 });
    const ids = page.keys.map(({ name }) => name.slice("note:".length));
    const notes = await Promise.all(ids.map(async (id) => {
      const value = await env.NOTES.get(`note:${id}`);
      return value === null ? null : JSON.parse(value);
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(notes) }],
      structuredContent: { notes, nextCursor: page.list_complete ? null : page.cursor },
    };
  });
}
