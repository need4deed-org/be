import { OpportunityType, TranslationStatus } from "need4deed-sdk";
import {
  Between,
  FindOptionsWhere,
  ILike,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
} from "typeorm";
import { describe, expect, it } from "vitest";
import Opportunity from "../../../../data/entity/opportunity/opportunity.entity";
import { QuerystringOpportunityFiltering } from "../../../../server/types";
import { getOpportunityWhere } from "../../../../server/utils/data/get-opportunity-where";
import { STAFF_ROLES } from "../../../../server/utils/data/is-staff-role";
import { berlinDayBoundaries } from "../../../../services/jobs/berlin-dates";

// getOpportunityWhere only ever returns an array when filter.district is
// set (be#1018) — every other test here passes no district, so this just
// narrows the type back to the single-object shape for `.deal` access.
function asSingle(
  where: FindOptionsWhere<Opportunity> | FindOptionsWhere<Opportunity>[],
): FindOptionsWhere<Opportunity> {
  return where as FindOptionsWhere<Opportunity>;
}

describe("getOpportunityWhere", () => {
  it("returns an empty object when neither filter nor appointment params are given", () => {
    expect(getOpportunityWhere(undefined)).toEqual({});
  });

  it("applies filter.type/status unchanged", () => {
    expect(
      getOpportunityWhere({
        type: ["regular"],
        status: ["opp-active"],
      } as never),
    ).toEqual({
      type: In(["regular"]),
      status: In(["opp-active"]),
    });
  });

  describe("search (be#972)", () => {
    it("ORs filter.search across title, info and profile fields, carrying other filters onto each", () => {
      const where = getOpportunityWhere({
        status: ["opp-active"],
        search: "tutoring",
      } as never) as FindOptionsWhere<Opportunity>[];
      expect(where.slice(0, 2)).toEqual([
        { status: In(["opp-active"]), title: ILike("%tutoring%") },
        { status: In(["opp-active"]), info: ILike("%tutoring%") },
      ]);
      expect(where).toHaveLength(3);
      expect(where[2].status).toEqual(In(["opp-active"]));
      const profile = where[2].id as unknown as {
        _type: string;
        _getSql: (alias: string) => string;
      };
      expect(profile._type).toBe("raw");
      for (const part of ["a.title", "JOIN skill o", "JOIN language o"]) {
        expect(profile._getSql("Opportunity.id")).toContain(part);
      }
    });

    // A literal "%" or "_" in a search term must match as text, not act as a
    // SQL wildcard/single-char-match.
    it("escapes LIKE metacharacters in filter.search", () => {
      const where = getOpportunityWhere({
        search: "50%_off",
      } as never) as FindOptionsWhere<Opportunity>[];
      expect(where.slice(0, 2)).toEqual([
        { title: ILike("%50\\%\\_off%") },
        { info: ILike("%50\\%\\_off%") },
      ]);
      const profile = where[2].id as unknown as {
        _objectLiteralParameters: Record<string, unknown>;
      };
      expect(profile._objectLiteralParameters.searchPattern).toBe(
        "%50\\%\\_off%",
      );
    });

    it("adds a displayed-translation branch when a search language is given", () => {
      const where = getOpportunityWhere(
        { status: ["opp-active"], search: "50%" } as never,
        undefined,
        4,
      ) as FindOptionsWhere<Opportunity>[];
      expect(where).toHaveLength(4);
      expect(where[2].status).toEqual(In(["opp-active"]));
      const raw = where[2].id as unknown as {
        _type: string;
        _objectLiteralParameters: Record<string, unknown>;
      };
      expect(raw._type).toBe("raw");
      expect(raw._objectLiteralParameters).toMatchObject({
        searchLanguageId: 4,
        searchTranslationStatus: TranslationStatus.DONE,
        searchPattern: "%50\\%%",
      });
    });

    it("crosses the search branches with the district branches", () => {
      const where = getOpportunityWhere({
        search: "x",
        district: "2",
      } as never) as FindOptionsWhere<Opportunity>[];
      expect(where).toHaveLength(6);
      expect(where.slice(0, 4)).toEqual([
        { title: ILike("%x%"), districtId: "2" },
        {
          title: ILike("%x%"),
          deal: { dealDistrict: { district: { id: "2" } } },
        },
        { info: ILike("%x%"), districtId: "2" },
        {
          info: ILike("%x%"),
          deal: { dealDistrict: { district: { id: "2" } } },
        },
      ]);
    });
  });

  it("applies filter.activity unchanged", () => {
    expect(getOpportunityWhere({ activity: ["3"] } as never)).toEqual({
      deal: { dealActivity: { activity: { id: In(["3"]) } } },
    });
  });

  it("filters district markers by agent and match status", () => {
    expect(
      getOpportunityWhere({
        agentId: [2, 4],
        match: ["vol-matched"],
      } as never),
    ).toEqual({
      agentId: In([2, 4]),
      statusMatch: In(["vol-matched"]),
    });
  });

  describe("excludeAccompanying", () => {
    it("sets type: Not(ACCOMPANYING) when true and no explicit filter.type is given", () => {
      const where = getOpportunityWhere(undefined, {
        excludeAccompanying: true,
      });
      expect(where).toEqual({ type: Not(OpportunityType.ACCOMPANYING) });
    });

    it("does nothing when false", () => {
      expect(
        getOpportunityWhere(undefined, { excludeAccompanying: false }),
      ).toEqual({});
    });

    it("leaves an explicit filter.type that doesn't include accompanying untouched", () => {
      const where = getOpportunityWhere({ type: ["events"] } as never, {
        excludeAccompanying: true,
      });
      expect(where).toEqual({ type: In(["events"]) });
    });

    it("strips accompanying out of an explicit filter.type that includes it, instead of ignoring the flag", () => {
      const where = getOpportunityWhere(
        { type: ["accompanying", "events"] } as never,
        { excludeAccompanying: true },
      );
      expect(where).toEqual({ type: In(["events"]) });
    });
  });

  describe("appointment date range", () => {
    it("uses MoreThanOrEqual anchored to Berlin midnight when only appointmentDateFrom is given", () => {
      const where = getOpportunityWhere(undefined, {
        appointmentDateFrom: "2026-06-01",
      });
      const { startOfDay } = berlinDayBoundaries(new Date(2026, 5, 1));
      expect(where).toEqual({
        onetimer: { date: MoreThanOrEqual(startOfDay) },
      });
    });

    it("uses LessThanOrEqual anchored to the end of the Berlin day when only appointmentDateTo is given", () => {
      const where = getOpportunityWhere(undefined, {
        appointmentDateTo: "2026-06-30",
      });
      const { endOfDay } = berlinDayBoundaries(new Date(2026, 5, 30));
      expect(where).toEqual({
        onetimer: { date: LessThanOrEqual(endOfDay) },
      });
    });

    it("uses Between with Berlin day boundaries when both are given", () => {
      const where = getOpportunityWhere(undefined, {
        appointmentDateFrom: "2026-06-01",
        appointmentDateTo: "2026-06-30",
      });
      const { startOfDay } = berlinDayBoundaries(new Date(2026, 5, 1));
      const { endOfDay } = berlinDayBoundaries(new Date(2026, 5, 30));
      expect(where).toEqual({
        onetimer: { date: Between(startOfDay, endOfDay) },
      });
    });

    it("throws BadRequestError on an unparseable date", () => {
      expect(() =>
        getOpportunityWhere(undefined, {
          appointmentDateFrom: "not-a-date",
        }),
      ).toThrow(/Invalid date/);
    });

    it("throws BadRequestError on an empty string instead of silently skipping validation", () => {
      expect(() =>
        getOpportunityWhere(undefined, { appointmentDateFrom: "" }),
      ).toThrow(/Invalid date/);
    });
  });

  describe("hasAppointmentDate", () => {
    it("sets onetimerId: Not(IsNull()) when true and no date range is given", () => {
      const where = getOpportunityWhere(undefined, {
        hasAppointmentDate: true,
      });
      expect(where).toEqual({ onetimerId: Not(IsNull()) });
    });

    it("does nothing when false", () => {
      expect(
        getOpportunityWhere(undefined, { hasAppointmentDate: false }),
      ).toEqual({});
    });

    it("is superseded by an explicit date range instead of being applied redundantly", () => {
      const where = getOpportunityWhere(undefined, {
        hasAppointmentDate: true,
        appointmentDateFrom: "2026-06-01",
      });
      const { startOfDay } = berlinDayBoundaries(new Date(2026, 5, 1));
      expect(where).toEqual({
        onetimer: { date: MoreThanOrEqual(startOfDay) },
      });
    });
  });

  it("keeps every deal constraint when several are combined", () => {
    const where = getOpportunityWhere({
      type: "",
      status: "",
      language: "1",
      activity: "3",
      skill: "4",
    });

    expect(asSingle(where).deal).toEqual({
      dealLanguage: { language: { id: "1" } },
      dealActivity: { activity: { id: "3" } },
      dealSkill: { skill: { id: "4" } },
    });
  });

  // be#1018: deal.dealDistrict is an optional preference list that's empty
  // for most opportunities, so filtering on it alone excluded ones that
  // only had the reliable Opportunity.districtId set. The fix ORs both
  // sources — which, living on different root relations, TypeORM can only
  // express as an array of alternative FindOptionsWhere.
  describe("district filter (be#1018)", () => {
    it("ORs Opportunity.districtId against deal.dealDistrict", () => {
      const where = getOpportunityWhere({
        type: "",
        status: "",
        district: "2",
      });

      expect(where).toEqual([
        { districtId: "2" },
        { deal: { dealDistrict: { district: { id: "2" } } } },
      ]);
    });

    it("ORs multiple district ids within each branch", () => {
      const where = getOpportunityWhere({
        type: "",
        status: "",
        district: ["2", "5"],
      } as unknown as QuerystringOpportunityFiltering["filter"]);

      expect(where).toEqual([
        { districtId: In(["2", "5"]) },
        { deal: { dealDistrict: { district: { id: In(["2", "5"]) } } } },
      ]);
    });

    it("carries every other filter identically onto both OR branches", () => {
      const where = getOpportunityWhere({
        type: "",
        status: "",
        language: "1",
        district: "2",
        activity: "3",
        skill: "4",
      });

      const otherDealConstraints = {
        dealLanguage: { language: { id: "1" } },
        dealActivity: { activity: { id: "3" } },
        dealSkill: { skill: { id: "4" } },
      };

      expect(where).toEqual([
        { districtId: "2", deal: otherDealConstraints },
        {
          deal: {
            ...otherDealConstraints,
            dealDistrict: { district: { id: "2" } },
          },
        },
      ]);
    });

    // Arrays are truthy even when empty — `filter?.district` alone would
    // otherwise treat `district: []` as "filter by district" and write an
    // unsatisfiable `IN ()` into both OR branches instead of applying no
    // district constraint.
    it("treats an empty district array as no district filter", () => {
      const where = getOpportunityWhere({
        type: "",
        status: "",
        district: [],
      } as unknown as QuerystringOpportunityFiltering["filter"]);

      expect(where).toEqual({});
    });
  });

  // be#1022 review: the "arrays are truthy even when empty" bug the district
  // fix addressed applies to every other array-shaped filter in this file
  // too — each goes through hasFilterValue instead of a bare `if (filter?.x)`.
  describe("empty-array filter values are treated as no filter", () => {
    it("filter.type: []", () => {
      expect(getOpportunityWhere({ type: [] } as never)).toEqual({});
    });

    it("filter.status: []", () => {
      expect(getOpportunityWhere({ status: [] } as never)).toEqual({});
    });

    it("filter.language: []", () => {
      expect(getOpportunityWhere({ language: [] } as never)).toEqual({});
    });

    it("filter.activity: []", () => {
      expect(getOpportunityWhere({ activity: [] } as never)).toEqual({});
    });

    it("filter.skill: []", () => {
      expect(getOpportunityWhere({ skill: [] } as never)).toEqual({});
    });
  });

  // Multiple selections arrive as an array at runtime (?language=3&language=4)
  // and become In([...]), which TypeORM ORs. The querystring type declares
  // every filter as `string`, hence the cast, see the
  // `// TODO: what about arrays?` above QuerystringOpportunityFiltering.
  it("ORs multiple values within a single filter", () => {
    const where = getOpportunityWhere({
      type: "",
      status: "",
      language: ["3", "4"],
    } as unknown as QuerystringOpportunityFiltering["filter"]);

    expect(asSingle(where).deal).toEqual({
      dealLanguage: { language: { id: In(["3", "4"]) } },
    });
  });

  it("applies only the language constraint when nothing else is selected", () => {
    const where = getOpportunityWhere({ type: "", status: "", language: "3" });

    expect(asSingle(where).deal).toEqual({
      dealLanguage: { language: { id: "3" } },
    });
  });

  // be#888's own repro: activity alone matched 1 row; activity plus a
  // non-matching language still matched that same 1, because the language
  // spread silently overwrote the activity spread on the shared `deal` key.
  // Asserting both constraints survive together is the unit-level proof that
  // no longer happens.
  it("keeps both activity and language when combined, matching be#888's repro", () => {
    const activityOnly = getOpportunityWhere({
      type: "",
      status: "",
      activity: "3",
    });
    expect(asSingle(activityOnly).deal).toEqual({
      dealActivity: { activity: { id: "3" } },
    });

    const activityPlusLanguage = getOpportunityWhere({
      type: "",
      status: "",
      activity: "3",
      language: "9",
    });
    expect(asSingle(activityPlusLanguage).deal).toEqual({
      dealActivity: { activity: { id: "3" } },
      dealLanguage: { language: { id: "9" } },
    });
  });

  it("scopes opportunity comment search to the given agent IDs and excludes staff authors when searchComments is an array", () => {
    const where = getOpportunityWhere(
      { search: "secret" },
      undefined,
      undefined,
      null,
      [10, 20],
    );
    const branches = Array.isArray(where) ? where : [where];
    const profileBranch = branches.find(
      (b) => b.id && typeof b.id === "object" && "getSql" in b.id,
    );
    expect(profileBranch).toBeDefined();
    const rawOp = profileBranch!.id as {
      getSql: (alias: string) => string;
      objectLiteralParameters: Record<string, unknown>;
    };
    const sql = rawOp.getSql("op.id");
    expect(sql).toContain("op.agent_id = ANY(:commentSearchAgentIds)");
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM "public"."user" u WHERE u.id = c.user_id AND u.role::text = ANY(:commentSearchStaffRoles))',
    );
    expect(rawOp.objectLiteralParameters).toMatchObject({
      searchPattern: "%secret%",
      commentSearchAgentIds: [10, 20],
      commentSearchStaffRoles: [...STAFF_ROLES],
    });
  });

  it("includes staff-authored comments when searchComments is true", () => {
    const where = getOpportunityWhere(
      { search: "secret" },
      undefined,
      undefined,
      null,
      true,
    );
    const branches = Array.isArray(where) ? where : [where];
    const profileBranch = branches.find(
      (b) => b.id && typeof b.id === "object" && "getSql" in b.id,
    );
    expect(profileBranch).toBeDefined();
    const rawOp = profileBranch!.id as {
      getSql: (alias: string) => string;
      objectLiteralParameters: Record<string, unknown>;
    };
    const sql = rawOp.getSql("op.id");
    expect(sql).toContain("FROM comment c");
    expect(sql).not.toContain("commentSearchStaffRoles");
  });
});
