import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-22",
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({ id: "c19d370a-cebd-4167-85cc-07e49cafee52" }),
      BETTER_AUTH_SECRET: bindings.secret(),
      DATABASE_URL: bindings.secret(),
    },
  },
});
