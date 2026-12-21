import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Identity } from "../src/identity";
import { createNotesHandler } from "../src/server";

export type RpcResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
};
export type RpcResponse = {
  method?: string;
  params?: Record<string, unknown>;
  result?: RpcResult & Record<string, unknown>;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

export const adminIdentity: Identity = {
  userId: "user-admin",
  orgId: "org-1",
  role: "admin",
};

export const memberIdentity: Identity = {
  userId: "user-member",
  orgId: "org-1",
  role: "member",
};

export function authInfoFor(identity: Identity): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: [],
    extra: { identity },
  };
}

export function parseMessage(body: string): RpcResponse {
  const data = body.split("\n").find((line) => line.startsWith("data:") && line.slice(5).trim());
  return JSON.parse(data ? data.slice(5).trim() : body) as RpcResponse;
}

export function mcpClient(identity: Identity = adminIdentity) {
  const handler = createNotesHandler();
  const authInfo = authInfoFor(identity);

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
    }), { authInfo });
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
    if (created.isError) throw new Error(created.content?.[0]?.text ?? "create_note failed");
    return created.structuredContent as { id: string; title: string; body: string };
  }

  return { handler, post, rpc, callTool, createNote };
}
