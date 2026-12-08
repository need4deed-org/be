import { OpportunityType, ProfileVolunteeringType } from "need4deed-sdk";
import { describe, expect, it } from "vitest";
import {
  legacyStatusType,
  toVolunteerTypes,
} from "../../../../server/utils/data/volunteer-types";

describe("toVolunteerTypes", () => {
  it("splits regular-accompanying, drops duplicates and unknown values", () => {
    expect(
      toVolunteerTypes([
        ProfileVolunteeringType.EVENTS,
        ProfileVolunteeringType.REGULAR_ACCOMPANYING,
        ProfileVolunteeringType.REGULAR,
        "nonsense",
      ]),
    ).toEqual([
      OpportunityType.ACCOMPANYING,
      OpportunityType.REGULAR,
      OpportunityType.EVENTS,
    ]);
  });
});

describe("legacyStatusType", () => {
  it.each([
    [[], null],
    [[OpportunityType.EVENTS], ProfileVolunteeringType.EVENTS],
    [
      [OpportunityType.REGULAR, OpportunityType.ACCOMPANYING],
      ProfileVolunteeringType.REGULAR_ACCOMPANYING,
    ],
    [
      [OpportunityType.EVENTS, OpportunityType.REGULAR],
      ProfileVolunteeringType.REGULAR,
    ],
  ])("%j -> %s", (types, expected) => {
    expect(legacyStatusType(types)).toBe(expected);
  });
});
