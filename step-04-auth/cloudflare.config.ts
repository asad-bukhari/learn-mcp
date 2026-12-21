import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-21",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "b1a5c965ec9b4c32a231b31fb4ffbe0f" }),
      AUTH_DB: bindings.d1({ id: "463b1c45-4028-435d-81d7-ea215b8b7b5b" }),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
