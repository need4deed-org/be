import { LanguageMatch, QueryParamsKeys, UserRole } from "need4deed-sdk";
import { describe, expect, it } from "vitest";
import {
  getVolunteerFilterWhere,
  getVolunteerWhere,
  normalizeVolunteerStatusFilter,
} from "../../../../server/utils/data/get-volunteer-where";
import { getVolunteerSearchFragment } from "../../../../server/utils/data/volunteer-search";
import { CallerVisibility } from "../../../../server/utils/pii/visible-persons";
import { rawConditions, rawParameters, rawSql } from "../../../where-operators";

const NEED4DEED_AGENT_ID = 106;

function visibility(
  personIds: number[],
  ownerAgentIds: number[] = [],
): CallerVisibility {
  return {
    userId: 1,
    role: UserRole.AGENT,
    personIds: new Set(personIds),
    opportunityIds: new Set(),
    agentIds: new Set(),
    matchedAgentIds: new Set(),
    ownerAgentIds: new Set(ownerAgentIds),
    need4deedAgentId: NEED4DEED_AGENT_ID,
  };
}

describe("volunteer search", () => {
  it("normalizes frontend engagement and match status filters", () => {
    expect(normalizeVolunteerStatusFilter("new")).toBe("vol-new");
    expect(normalizeVolunteerStatusFilter(["new", "vol-active"])).toEqual([
      "vol-new",
      "vol-active",
    ]);
    expect(normalizeVolunteerStatusFilter(undefined)).toBeUndefined();
  });

  it("matches person fields, deal options, owner NGO and notes for a privileged caller", () => {
    const { sql, params } = getVolunteerSearchFragment("ann", null);
    for (const part of [
      "NULLIF(p.last_name, '')) ILIKE :searchPattern",
      "p.phone ILIKE :searchPattern",
      "JOIN language o",
      "JOIN skill o",
      "JOIN activity o",
      "JOIN district o",
      "a.id = v.owner_agent_id",
      "v.info_about ILIKE :searchPattern",
    ]) {
      expect(sql).toContain(part);
    }
    expect(sql).not.toContain(":searchPersonIds");
    expect(params.searchPattern).toBe("%ann%");
  });

  it("scopes person fields to visible persons and skips notes for a masked caller", () => {
    const { sql, params } = getVolunteerSearchFragment(
      "ann",
      visibility([7, 9]),
    );
    expect(sql).toContain("p.id = ANY(:searchPersonIds) AND (");
    expect(sql).not.toContain("info_about");
    expect(params.searchPersonIds).toEqual([7, 9]);
  });

  it("escapes LIKE metacharacters", () => {
    expect(getVolunteerSearchFragment("a_b%", null).params.searchPattern).toBe(
      "%a\\_b\\%%",
    );
  });

  it.each(["+4930123", "+49 (30) 123-4", "030/123.45"])(
    "adds a digits-only phone match for %j",
    (search) => {
      const { sql, params } = getVolunteerSearchFragment(search, null);
      expect(sql).toContain("LIKE :searchDigits");
      expect(params.searchDigits).toBe(`%${search.replace(/\D/g, "")}%`);
    },
  );

  it.each(["ann", "Ann 030", "12", "+ -"])(
    "adds no digits-only phone match for %j",
    (search) => {
      expect(getVolunteerSearchFragment(search, null).sql).not.toContain(
        ":searchDigits",
      );
    },
  );

  it("ANDs the search with a masked caller's visibility", () => {
    const where = getVolunteerWhere({ search: "ann" }, visibility([7], [4]));
    const id = (
      where as unknown as {
        id?: { _type: string; _value: { _getSql: (a: string) => string }[] };
      }
    ).id;
    expect(id?._type).toBe("and");
    const [search, scope] = id?._value ?? [];
    expect(search._getSql("Volunteer.id")).toContain("NULLIF(p.first_name");
    expect(scope._getSql("Volunteer.id")).toContain("owner_agent_id IS NULL");
  });

  it("filters deal options with EXISTS subqueries instead of joins", () => {
    const where = getVolunteerFilterWhere({
      district: ["3"],
      activity: "4",
      skill: ["5", "6"],
    });
    expect(Object.keys(where)).toEqual(["dealId"]);
    expect(rawSql(where.dealId, "v.deal_id")).toEqual(
      ["activity", "skill", "district"].map(
        (option) =>
          `EXISTS (SELECT 1 FROM deal_${option} j WHERE j.deal_id = v.deal_id AND j.${option}_id = ANY(:deal${option[0].toUpperCase()}${option.slice(1)}Ids))`,
      ),
    );
    expect(rawParameters(where.dealId)).toEqual({
      dealActivityIds: ["4"],
      dealSkillIds: ["5", "6"],
      dealDistrictIds: ["3"],
    });
  });

  it("treats empty deal option arrays as no filter", () => {
    expect(
      getVolunteerFilterWhere({ language: [], activity: [], district: [] }),
    ).toEqual({});
  });
});

describe("volunteer language match", () => {
  const filter = {
    language: ["3", "5", "3"],
    [QueryParamsKeys.LANGUAGE_MATCH]: LanguageMatch.ALL,
  };

  it("keeps the original any filter as the default", () => {
    const expected = { dealLanguageIds: filter.language };
    expect(
      rawParameters(
        getVolunteerFilterWhere({ language: filter.language }).dealId,
      ),
    ).toEqual(expected);
    expect(
      rawParameters(
        getVolunteerFilterWhere({
          ...filter,
          [QueryParamsKeys.LANGUAGE_MATCH]: LanguageMatch.ANY,
        }).dealId,
      ),
    ).toEqual(expected);
  });

  it("does not filter on language match mode alone", () => {
    expect(
      getVolunteerWhere({
        [QueryParamsKeys.LANGUAGE_MATCH]: LanguageMatch.ALL,
      }),
    ).toEqual({});
  });

  it("combines all-language matching with availability and other deal filters", () => {
    const where = getVolunteerWhere({ ...filter, district: ["7"] }, null, [9]);
    expect(where.deal).toBeUndefined();
    expect(
      rawConditions(where.dealId).map((raw) => raw.objectLiteralParameters),
    ).toEqual([
      { selectedLanguageIds: [3, 5], selectedLanguageCount: 2 },
      { dealDistrictIds: ["7"] },
      { availabilityDealIds: [9] },
    ]);
  });
});

describe("getVolunteerWhere owner scoping (be#1056)", () => {
  type RawCondition = {
    _type: string;
    _getSql: (alias: string) => string;
    _objectLiteralParameters: Record<string, unknown>;
  };
  const condition = (where: object, key: "ownerAgentId" | "id") =>
    (where as Record<string, RawCondition | undefined>)[key];

  it("adds no owner condition for a privileged caller without a filter", () => {
    expect(getVolunteerWhere({}, null)).toEqual({});
  });

  it("filters a privileged caller by ownerAgent, incl. none and linked volunteers", () => {
    const where = getVolunteerWhere(
      { ownerAgent: ["4", "none"] },
      null,
      null,
      NEED4DEED_AGENT_ID,
    );
    expect(condition(where, "ownerAgentId")).toBeUndefined();
    const owner = condition(where, "id");
    expect(owner?._getSql("Volunteer.id")).toBe(
      `Volunteer.id IN (SELECT id FROM volunteer WHERE (owner_agent_id IS NULL OR owner_agent_id = ${NEED4DEED_AGENT_ID}) OR owner_agent_id = ANY(:requestedOwners) UNION SELECT volunteer_id FROM volunteer_agent_link WHERE agent_id = ANY(:requestedLinkAgents))`,
    );
    expect(owner?._objectLiteralParameters.requestedOwners).toEqual([4]);
  });

  it("limits a masked caller to no owner, visible owners or visible persons", () => {
    const where = getVolunteerWhere({}, visibility([7], [4, 5]));
    expect(condition(where, "ownerAgentId")).toBeUndefined();
    const scope = condition(where, "id");
    expect(scope?._getSql("Volunteer.id")).toBe(
      `Volunteer.id IN (SELECT id FROM volunteer WHERE (owner_agent_id IS NULL OR owner_agent_id = ${NEED4DEED_AGENT_ID}) OR owner_agent_id = ANY(:visibleOwners) OR person_id = ANY(:visiblePersons))`,
    );
    expect(scope?._objectLiteralParameters).toEqual({
      visibleOwners: [4, 5],
      visiblePersons: [7],
    });
  });

  it("treats the need4deed agent as the pool, same as none (be#1468)", () => {
    const where = getVolunteerWhere(
      { ownerAgent: String(NEED4DEED_AGENT_ID) },
      null,
      null,
      NEED4DEED_AGENT_ID,
    );
    expect(condition(where, "id")?._getSql("Volunteer.id")).toContain(
      `(owner_agent_id IS NULL OR owner_agent_id = ${NEED4DEED_AGENT_ID}) OR`,
    );
  });

  it("ANDs a requested owner with the caller's visibility", () => {
    const where = getVolunteerWhere({ ownerAgent: "9" }, visibility([], [4]));
    const id = condition(where, "id") as unknown as {
      _type: string;
      _value: RawCondition[];
    };
    expect(id._type).toBe("and");
    const [owner, scope] = id._value;
    expect(owner._objectLiteralParameters.requestedOwners).toEqual([9]);
    expect(scope._objectLiteralParameters).toMatchObject({
      visibleOwners: [4],
    });
  });

  it("omits the platform pool clause when excludePlatformPool is set", () => {
    const where = getVolunteerWhere(
      {},
      { ...visibility([7], [4, 5]), excludePlatformPool: true },
    );
    const scope = condition(where, "id");
    expect(scope?._getSql("Volunteer.id")).toBe(
      "Volunteer.id IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:visibleOwners) OR person_id = ANY(:visiblePersons))",
    );
    expect(scope?._objectLiteralParameters).toEqual({
      visibleOwners: [4, 5],
      visiblePersons: [7],
    });
  });
});
