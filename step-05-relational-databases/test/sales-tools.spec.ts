import { describe, expect, it } from "vitest";
import { compareQuestionRows, rowKey } from "../src/sales/compare";
import { businessQuestionNames, questionDefinitions } from "../src/sales/questions";
import { adminIdentity, mcpClient } from "./support";

type ToolDescription = {
  name: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean };
  inputSchema?: {
    properties?: Record<string, unknown>;
    required?: string[];
  };
};

describe("sales read-only tools", () => {
  it("advertises three read-only tools scoped to the signed-in company", async () => {
    const client = mcpClient(adminIdentity);
    const response = await client.rpc("tools/list", {});
    expect(response.error).toBeUndefined();
    const tools = (response.result as unknown as { tools: ToolDescription[] }).tools;
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = byName.get(name);
      expect(tool, name).toBeTruthy();
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.description?.length ?? 0).toBeGreaterThan(20);
      expect(tool?.description?.toLowerCase()).toContain("company");
    }

    const describeTool = byName.get("describe_schema")!;
    expect(Object.keys(describeTool.inputSchema?.properties ?? {})).toEqual([]);

    for (const name of ["answer_business_question", "compare_designs"]) {
      const tool = byName.get(name)!;
      const properties = tool.inputSchema?.properties ?? {};
      expect(Object.keys(properties)).toEqual(["question"]);
      expect(tool.inputSchema?.required).toEqual(["question"]);
      expect(JSON.stringify(properties)).toContain("monthly_revenue");
      expect(JSON.stringify(properties)).not.toMatch(/"sql"/i);
    }
  });

  it("defines ten named questions, each with fixed normalized and flat SQL using $1", () => {
    expect(businessQuestionNames).toHaveLength(10);
    expect(new Set(businessQuestionNames).size).toBe(10);
    for (const name of businessQuestionNames) {
      const definition = questionDefinitions[name];
      expect(definition.normalizedSql).toContain("$1");
      expect(definition.flatSql).toContain("$1");
      expect(definition.normalizedSql).not.toContain("${");
      expect(definition.flatSql).not.toContain("${");
      if (name === "average_order_value") {
        expect(definition.keyFields).toEqual([]);
      } else {
        expect(definition.keyFields.length).toBeGreaterThan(0);
      }
      expect(definition.valueFields.length).toBeGreaterThan(0);
    }
  });

  it("reports missing and changed rows by question key", () => {
    const normalized = [
      { month: "2025-01", orders: 1, revenue: 100 },
      { month: "2025-02", orders: 2, revenue: 200 },
    ];
    const flat = [
      { month: "2025-01", orders: 1, revenue: 90 },
      { month: "2025-03", orders: 3, revenue: 300 },
    ];
    const differences = compareQuestionRows("monthly_revenue", normalized, flat);
    expect(differences.onlyInNormalized.map((item) => item.key)).toEqual(["month=2025-02"]);
    expect(differences.onlyInFlat.map((item) => item.key)).toEqual(["month=2025-03"]);
    expect(differences.changed).toEqual([
      {
        key: "month=2025-01",
        field: "revenue",
        normalized: 100,
        flat: 90,
        delta: 10,
      },
    ]);
  });

  it("uses a single overall key for single-row aggregate questions", () => {
    expect(rowKey({ orders: 1 }, [])).toBe("(overall)");
    expect(rowKey({ month: "2025-01" }, ["month"])).toBe("month=2025-01");
  });
});
