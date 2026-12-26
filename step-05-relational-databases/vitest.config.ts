import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const TEST_SECRET = "test-secret-at-least-32-characters-long-for-tests";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations("./migrations");
      return {
        config: true,
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: TEST_SECRET,
            TEST_MIGRATIONS: migrations,
          },
        },
      };
    }),
  ],
});
