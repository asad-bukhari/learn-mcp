import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type JsonRpcResponse = {
  result?: { content?: Array<{ type: string; text?: string }> };
  error?: { code: number; message: string };
};

function parseJsonRpc(body: string): JsonRpcResponse {
  const dataLine = body
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .find((line) => line.length > 0);

  return JSON.parse(dataLine ?? body) as JsonRpcResponse;
}

async function callGreet(name: string): Promise<string> {
  const request = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: name,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });

  const response = await exports.default.fetch(request);
  const message = parseJsonRpc(await response.text());

  if (message.error) {
    throw new Error(`greet failed: ${message.error.message}`);
  }

  const text = message.result?.content?.[0]?.text;
  if (text === undefined) {
    throw new Error("greet returned no text content");
  }
  return text;
}

describe("stateless MCP server", () => {
  it(
    "answers 20 concurrent greet calls with each caller's own name",
    async () => {
      const names = Array.from(
        { length: 20 },
        (_, i) => `caller-${String(i + 1).padStart(2, "0")}`,
      );

      const greetings = await Promise.all(names.map((name) => callGreet(name)));

      expect(greetings).toEqual(
        names.map((name) => `Hello, ${name}! Welcome to Stockroom.`),
      );
    },
    20_000,
  );
});
