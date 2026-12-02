import { describe, expect, it } from "vitest";
import { validateActivityLogEntry } from "../../../../server/utils/data/validate-activity-log-entry";

describe("validateActivityLogEntry", () => {
  const now = new Date("2026-12-01T23:30:00Z");

  it("accepts today in Berlin, even when it's tomorrow's date in UTC terms", () => {
    expect(() =>
      validateActivityLogEntry({ date: "2026-12-02", hours: 24 }, now),
    ).not.toThrow();
  });

  it("rejects a date after today in Berlin", () => {
    expect(() =>
      validateActivityLogEntry({ date: "2026-12-03", hours: 1 }, now),
    ).toThrow("future date");
  });

  it("rejects more than 24 hours", () => {
    expect(() =>
      validateActivityLogEntry({ date: "2026-12-01", hours: 24.5 }, now),
    ).toThrow("24 hours");
  });

  it("allows a PATCH that changes only one field", () => {
    expect(() => validateActivityLogEntry({ hours: 3 }, now)).not.toThrow();
  });
});
