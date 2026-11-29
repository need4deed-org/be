import { describe, expect, it } from "vitest";
import { streetFromAddress } from "../../../../server/utils/data/get-or-create-submitter-person";

describe("streetFromAddress", () => {
  it.each([
    ["Musterstr. 1, 12345 Berlin", "Musterstr. 1"],
    ["Musterstr. 1 12345 Berlin", "Musterstr. 1"],
    ["Some Street 12", "Some Street 12"],
    ["", ""],
    ["   ", ""],
    ["12345 Berlin", ""],
  ])("%j -> %j", (input, expected) => {
    expect(streetFromAddress(input)).toBe(expected);
  });
});
