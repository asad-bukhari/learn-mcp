import { describe, expect, it } from "vitest";
import { withSalesDb } from "../src/sales/db";

describe("withSalesDb", () => {
  it("explains how to set DATABASE_URL instead of failing with an opaque pg error", async () => {
    await expect(
      withSalesDb({ DATABASE_URL: "" }, async () => "unused"),
    ).rejects.toThrow("DATABASE_URL is not set");
  });
});
