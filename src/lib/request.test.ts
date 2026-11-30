import { describe, it, expect } from "vitest";
import { readJsonObject, isIsoDate } from "@/lib/request";

describe("request", () => {
  describe("readJsonObject", () => {
    it("should parse valid JSON object", async () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        body: JSON.stringify({ key: "value" }),
      });
      const result = await readJsonObject(request);
      expect(result).toEqual({ key: "value" });
    });

    it("should return null for non-object JSON", async () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        body: JSON.stringify([1, 2, 3]),
      });
      const result = await readJsonObject(request);
      expect(result).toBeNull();
    });

    it("should return null for invalid JSON", async () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        body: "not json",
      });
      const result = await readJsonObject(request);
      expect(result).toBeNull();
    });

    it("should return null for empty body", async () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        body: "",
      });
      const result = await readJsonObject(request);
      expect(result).toBeNull();
    });
  });

  describe("isIsoDate", () => {
    it("should accept valid ISO date", () => {
      expect(isIsoDate("2024-01-15")).toBe(true);
    });

    it("should reject non-date strings", () => {
      expect(isIsoDate("not-a-date")).toBe(false);
    });

    it("should reject year before 1000", () => {
      expect(isIsoDate("0999-01-01")).toBe(false);
    });

    it("should accept leap year date", () => {
      expect(isIsoDate("2024-02-29")).toBe(true);
    });
  });
});
