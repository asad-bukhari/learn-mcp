import { describe, expect, it } from "vitest";
import { createNotesHandler } from "../src/server";

type RpcResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
};
type RpcResponse = {
  method?: string;
  params?: Record<string, unknown>;
  result?: RpcResult & Record<string, unknown>;
  error?: { code: number; message: string; data?: { uri?: string } };
};

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

function parseMessage(body: string): RpcResponse {
  const data = body.split("\n").find((line) => line.startsWith("data:") && line.slice(5).trim());
  return JSON.parse(data ? data.slice(5).trim() : body) as RpcResponse;
}

function client() {
  const handler = createNotesHandler();

  async function post(body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) {
    return handler.fetch(new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
      signal,
    }));
  }

  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const response = await post({ jsonrpc: "2.0", id: 1, method, params });
    return parseMessage(await response.text());
  }

  async function callTool(name: string, args: Record<string, unknown>) {
    const response = await rpc("tools/call", { name, arguments: args });
    if (response.error) throw new Error(response.error.message);
    return response.result!;
  }

  async function createNote(title: string, body: string, category = "general") {
    const created = await callTool("create_note", { title, body, category });
    return created.structuredContent as { id: string; title: string; body: string };
  }

  return { post, rpc, callTool, createNote };
}

describe("notes as resources", () => {
  it("lists each note with a note://{id} URI and reads its text", async () => {
    const { rpc, createNote } = client();
    const note = await createNote("Resource note", "Read this note as a resource.");
    const listed = await rpc("resources/list");
    const resources = listed.result!.resources as Array<Record<string, unknown>>;
    const entry = resources.find((resource) => resource.uri === `note://${note.id}`);
    expect(entry).toMatchObject({
      uri: `note://${note.id}`,
      name: "Resource note",
      title: "Resource note",
      mimeType: "text/markdown",
    });
    expect(entry).not.toHaveProperty("text");

    const templates = await rpc("resources/templates/list");
    expect(templates.result!.resourceTemplates).toContainEqual(expect.objectContaining({
      name: "note",
      uriTemplate: "note://{id}",
    }));

    const read = await rpc("resources/read", { uri: `note://${note.id}` });
    const contents = read.result!.contents as Array<Record<string, unknown>>;
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: `note://${note.id}`, mimeType: "text/markdown" });
    expect(contents[0].text).toContain("Resource note");
    expect(contents[0].text).toContain("Read this note as a resource.");
  });

  it("returns the not-found error for missing or invalid note URIs", async () => {
    const { rpc } = client();
    const missingUri = `note://${crypto.randomUUID()}`;
    const missing = await rpc("resources/read", { uri: missingUri });
    expect(missing.error).toMatchObject({ code: -32602, data: { uri: missingUri } });
    expect(missing.result).toBeUndefined();

    const invalid = await rpc("resources/read", { uri: "note://not-a-uuid" });
    expect(invalid.error?.code).toBe(-32602);
    expect(invalid.error?.message).toContain("valid note UUID");
  });

  it("notifies an open subscriptions/listen stream when notes are created and deleted", async () => {
    const { post, callTool, createNote } = client();
    const controller = new AbortController();
    const stream = await post({
      jsonrpc: "2.0",
      id: "listen-test",
      method: "subscriptions/listen",
      params: { _meta: envelope, notifications: { resourcesListChanged: true } },
    }, {
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "subscriptions/listen",
    }, controller.signal);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");

    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    async function nextMessage() {
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (frame.includes("data:")) return parseMessage(frame);
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("Listen stream closed before the expected notification");
        buffer += decoder.decode(value, { stream: true });
      }
    }

    try {
      const ack = await nextMessage();
      expect(ack.method).toBe("notifications/subscriptions/acknowledged");
      expect(ack.params).toMatchObject({ notifications: { resourcesListChanged: true } });

      const note = await createNote("Stream note", "Created while listening.", "call");
      const created = await nextMessage();
      expect(created.method).toBe("notifications/resources/list_changed");
      expect((created.params?._meta as Record<string, unknown>)?.["io.modelcontextprotocol/subscriptionId"]).toBe("listen-test");

      const deleted = await callTool("delete_note", { id: note.id });
      expect(deleted.isError).toBeFalsy();
      const removed = await nextMessage();
      expect(removed.method).toBe("notifications/resources/list_changed");
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  });
});
