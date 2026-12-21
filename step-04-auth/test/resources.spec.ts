import { describe, expect, it } from "vitest";
import { mcpClient, parseMessage } from "./support";

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

describe("notes as resources", () => {
  it("lists each note with a note://{id} URI and reads its text", async () => {
    const { rpc, createNote } = mcpClient();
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
    const { rpc } = mcpClient();
    const missingUri = `note://${crypto.randomUUID()}`;
    const missing = await rpc("resources/read", { uri: missingUri });
    expect(missing.error).toMatchObject({ code: -32602, data: { uri: missingUri } });
    expect(missing.result).toBeUndefined();

    const invalid = await rpc("resources/read", { uri: "note://not-a-uuid" });
    expect(invalid.error?.code).toBe(-32602);
    expect(invalid.error?.message).toContain("valid note UUID");
  });

  it("notifies an open subscriptions/listen stream when notes are created and deleted", async () => {
    const { post, callTool, createNote } = mcpClient();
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
