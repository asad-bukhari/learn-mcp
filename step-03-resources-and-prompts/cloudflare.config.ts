import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    compatibilityDate: "2026-12-21",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "56f52d7ec4a145c694e0583f177f9bd1" }),
    },
  },
});
