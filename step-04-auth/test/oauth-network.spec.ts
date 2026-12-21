import { describe, expect, it } from "vitest";
import { createClientMetadataFetcher } from "../src/oauth-network";

const CLIENT_ID_URL = "https://client.example/oauth/client.json";

describe("Client ID Metadata Document fetcher", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses redirect status ${status}`, async () => {
      const fetcher = createClientMetadataFetcher(async () =>
        new Response(null, {
          status,
          headers: { location: "https://internal.example/metadata.json" },
        }),
      );
      await expect(fetcher(CLIENT_ID_URL)).rejects.toThrow(`refused redirect (HTTP ${status})`);
    });
  }

  it("allows 304 Not Modified for cache revalidation", async () => {
    let seen: Request | undefined;
    const fetcher = createClientMetadataFetcher(async (input) => {
      seen = input as Request;
      return new Response(null, { status: 304, headers: { etag: '"v1"' } });
    });
    const response = await fetcher(CLIENT_ID_URL, {
      headers: { "If-None-Match": '"v1"' },
      redirect: "manual",
    });
    expect(response.status).toBe(304);
    expect(seen?.redirect).toBe("manual");
    expect(seen?.headers.get("if-none-match")).toBe('"v1"');
  });

  it("passes a normal 200 response through", async () => {
    const fetcher = createClientMetadataFetcher(async () =>
      new Response('{"client_id":"https://client.example/oauth/client.json"}', {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const response = await fetcher(CLIENT_ID_URL);
    expect(response.status).toBe(200);
  });

  it("rejects non-HTTPS, private hosts and non-GET methods", async () => {
    const fetcher = createClientMetadataFetcher(async () => new Response("ok"));
    await expect(fetcher("http://client.example/client.json")).rejects.toThrow("requires HTTPS");
    await expect(fetcher("https://127.0.0.1/client.json")).rejects.toThrow("public-routable");
    await expect(fetcher("https://169.254.169.254/latest/meta-data")).rejects.toThrow("public-routable");
    await expect(fetcher(CLIENT_ID_URL, { method: "POST" })).rejects.toThrow("only GET and HEAD");
  });
});
