# Step 01 notes

Live MCP URL: https://learn-mcp-step-01.asadbukhari65813.workers.dev/mcp

## Run locally

```bash
npm install
npm run dev      # cf dev (Vite), http://localhost:5173/mcp
```

The local server is useful for quick checks and costs nothing from your Cloudflare allowance. Point the MCP Inspector at `http://localhost:5173/mcp` to list and call the `greet` and `get_time` tools. Claude and ChatGPT can only reach the deployed URL, not `localhost`.

## Test and type-check

```bash
npm test         # vitest run, in the Workers runtime via @cloudflare/vitest-plugin
npm run typecheck  # cf workers types && tsc
```

The test sends 20 concurrent `greet` calls with different names and checks each reply keeps its own name. That proves the server keeps no per-request state in module scope.

## Deploy

```bash
npx cf auth login   # once, then approve in the browser
npm run deploy      # cf deploy
```

`cf deploy` builds with Vite (`@cloudflare/vite-plugin` v2), uploads the Worker `learn-mcp-step-01`, and prints its `*.workers.dev` URL. Read the Worker name and bindings before approving. After a deploy, the MCP URL is the printed URL plus `/mcp`.

## Project layout

- `src/index.ts` — the MCP server: `createMcpHandler(createServer, { route: "/mcp" })`, created once at module level; the factory builds a fresh server per request.
- `cloudflare.config.ts` — Worker name, entry point and compatibility date (`cf` reads this; there is no `wrangler.jsonc`).
- `vite.config.ts` — Cloudflare Vite plugin for building with `cf`.
- `vitest.config.ts` — Vitest with `cloudflareTest({ config: true })`, so tests read `cloudflare.config.ts`.
- `test/stateless.spec.ts` — the concurrency test.

## Using it in clients

Add the live `/mcp` URL as a custom connector in Claude (**Customize → Connectors**) or as a custom MCP server in ChatGPT. Each step gets a new URL, so add one connector per step.
