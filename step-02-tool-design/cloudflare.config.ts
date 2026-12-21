import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-19",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "cac81db421694f7ca9f2e07a45257b89" }),
    },
  },
});
