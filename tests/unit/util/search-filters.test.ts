import { describe, expect, it } from "vitest";

import { dateFilterParams, parseStatus } from "../../../src/util/search-filters.js";

describe("parseStatus", () => {
  it("passes 'active' / 'completed' through and a status value as a number", () => {
    expect(parseStatus(undefined)).toBeUndefined();
    expect(parseStatus("active")).toBe("active");
    expect(parseStatus("completed")).toBe("completed");
    expect(parseStatus("0")).toBe(0);
    expect(parseStatus("100")).toBe(100);
  });

  it.each(["101", "-1", "1.5", "done", ""])("rejects %j", (input) => {
    expect(() => parseStatus(input)).toThrowError(/--status must be 'active', 'completed', or an integer 0-100/);
  });
});

describe("dateFilterParams", () => {
  it("keeps the date filters given and leaves out empty ones", () => {
    expect(dateFilterParams({})).toEqual({});
    expect(dateFilterParams({ toggled: "thisWeek", due: "", created: "past" })).toEqual({
      toggled: "thisWeek",
      created: "past",
    });
  });
});
