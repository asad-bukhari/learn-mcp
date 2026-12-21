import { describe, expect, it } from "vitest";
import { mcpClient } from "./support";

describe("notes tools", () => {
  it("creates, retrieves, lists and deletes a note in KV", async () => {
    const { callTool } = mcpClient();
    const created = await callTool("create_note", {
      title: "Price list follow-up",
      body: "Send the updated price list on Friday.",
      category: "follow_up",
    });
    expect(created.isError).toBeFalsy();
    const note = created.structuredContent!;
    expect(note.id).toBeTypeOf("string");
    expect(created.content?.[0]?.text).toContain("Created note");
    const found = await callTool("get_note", { id: note.id });
    expect(found.structuredContent).toEqual(note);
    expect(found.content?.[0]?.text).toContain("Retrieved note");
    const listed = await callTool("list_notes", { limit: 50 });
    expect(listed.structuredContent?.notes).toContainEqual(note);
    expect(listed.content?.[0]?.text).toContain("Returned");
    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ deleted: true, id: note.id });
    expect(deleted.content?.[0]?.text).toContain("Deleted note");
    expect((await callTool("get_note", { id: note.id })).isError).toBe(true);
  });

  it("rejects invalid note input", async () => {
    const { callTool } = mcpClient();
    const response = await callTool("create_note", { title: "", body: "Text", category: "general" });
    expect(response.isError).toBe(true);
    expect(response.content?.[0]?.text).toContain("Provide a nonempty title");
  });

  it("explains how to correct invalid IDs, categories and limits", async () => {
    const { callTool } = mcpClient();
    const invalidId = await callTool("get_note", { id: "not-a-uuid" });
    expect(invalidId.isError).toBe(true);
    expect(invalidId.content?.[0]?.text).toContain("valid note UUID");
    const invalidCategory = await callTool("create_note", {
      title: "Call", body: "Discuss pricing", category: "other",
    });
    expect(invalidCategory.isError).toBe(true);
    expect(invalidCategory.content?.[0]?.text).toContain("Choose call");
    const invalidLimit = await callTool("list_notes", { limit: 100 });
    expect(invalidLimit.isError).toBe(true);
    expect(invalidLimit.content?.[0]?.text).toContain("1 to 50");
  });

  it("explains how to recover from a missing note", async () => {
    const { callTool } = mcpClient();
    const id = crypto.randomUUID();
    for (const tool of ["get_note", "delete_note"]) {
      const response = await callTool(tool, { id });
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toEqual({ error: "note_not_found", id });
      expect(response.content?.[0]?.text).toContain("list_notes");
    }
  });
});
