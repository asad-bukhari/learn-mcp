import { describe, expect, it } from "vitest";
import { createNotesHandler } from "../src/server";

type RpcResponse = {
  result?: {
    prompts?: Array<Record<string, unknown>>;
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
  };
  error?: { code: number; message: string };
};

const handler = createNotesHandler();

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await handler.fetch(new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data:") && line.slice(5).trim());
  return JSON.parse(data ? data.slice(5).trim() : body) as RpcResponse;
}

describe("summarize_notes prompt", () => {
  it("lists the prompt with an optional tag argument", async () => {
    const listed = await rpc("prompts/list");
    expect(listed.error).toBeUndefined();
    const prompt = listed.result!.prompts!.find((item) => item.name === "summarize_notes");
    expect(prompt).toMatchObject({
      name: "summarize_notes",
      title: "Summarize notes",
      arguments: [expect.objectContaining({ name: "tag", required: false })],
    });
  });

  it("returns a message that uses the notes tools and resources", async () => {
    const result = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(result.error).toBeUndefined();
    const messages = result.result!.messages!;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    const text = messages[0].content.text!;
    expect(text).toContain("Summarize my account notes");
    expect(text).toContain("list_notes");
    expect(text).toContain("note://{id}");
    expect(text).toContain("get_note");
    expect(text).toContain("Cover all notes");
  });

  it("focuses the prompt on a supplied tag", async () => {
    const result = await rpc("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    const text = result.result!.messages![0].content.text!;
    expect(text).toContain('"pricing"');
    expect(text).toContain("title, body or category");
    expect(text).not.toContain("Cover all notes");
  });

  it("rejects an empty tag and an unknown prompt with an invalid-params error", async () => {
    const emptyTag = await rpc("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "   " },
    });
    expect(emptyTag.error).toMatchObject({ code: -32602 });
    expect(emptyTag.error?.message).toContain("nonempty tag");

    const unknown = await rpc("prompts/get", { name: "missing_prompt", arguments: {} });
    expect(unknown.error).toMatchObject({ code: -32602 });
  });
});
