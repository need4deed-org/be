import { FastifyInstance } from "fastify";
import {
  OpportunityStatusType,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import DealActivity from "../../../data/entity/m2m/deal-activity";
import DealDistrict from "../../../data/entity/m2m/deal-district";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import Activity from "../../../data/entity/profile/activity.entity";
import Skill from "../../../data/entity/profile/skill.entity";
import User from "../../../data/entity/user.entity";
import { DealType } from "../../../data/types";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";
import { captureSql, maxToManyJoins } from "../../sql-capture";

const PASSWORD = "test_password";

describe("GET /volunteer/opportunity activities and location", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const title = `VolOppList ${suffix}`;
  let dealId: number;
  let opportunityId: number;
  let activityIds: number[];
  let districtIds: number[];
  let personId: number;
  let cookie: string;

  const list = async (query = "") => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer/opportunity?limit=100&type=${OpportunityType.REGULAR}&status=${OpportunityStatusType.SEARCHING}&search=${encodeURIComponent(title)}${query}`,
      cookies: { [accessCookieName]: cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res;
  };

  const listed = async (query = "") => {
    const res = await list(query);
    const row = res
      .json()
      .data.find((row: { id: number }) => row.id === opportunityId);
    expect(row, res.body).toBeDefined();
    return row;
  };

  const ids = (options: { id: number }[]) =>
    options.map((option) => option.id).sort((a, b) => a - b);

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    personId = (
      await fastify.db.personRepository.save(
        new Person({ firstName: "Coordinator", lastName: `VolOpp${suffix}` }),
      )
    ).id;
    const email = `vol-opp-list-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookie = login.cookies.find((c) => c.name === accessCookieName)!.value;

    activityIds = (
      await getRepository(dataSource, Activity).find({
        select: { id: true },
        order: { id: "ASC" },
        take: 2,
      })
    ).map((activity) => activity.id);
    districtIds = (
      await fastify.db.districtRepository.find({
        select: { id: true },
        order: { id: "ASC" },
        take: 2,
      })
    ).map((district) => district.id);
    if (activityIds.length < 2 || districtIds.length < 2) {
      throw new Error("Fixture needs two seeded activities and districts.");
    }

    const deal = await fastify.db.dealRepository.save(
      new Deal({
        type: DealType.OPPORTUNITY,
        postcodeId: (await firstSeeded(fastify.db.postcodeRepository)).id,
      }),
    );
    dealId = deal.id;
    await getRepository(dataSource, DealActivity).save(
      activityIds.map((activityId) => new DealActivity({ dealId, activityId })),
    );
    await getRepository(dataSource, DealDistrict).save(
      districtIds.map((districtId) => new DealDistrict({ dealId, districtId })),
    );
    opportunityId = (
      await fastify.db.opportunityRepository.save(
        new Opportunity({
          title,
          type: OpportunityType.REGULAR,
          status: OpportunityStatusType.SEARCHING,
          dealId,
        }),
      )
    ).id;
  });

  afterAll(async () => {
    if (opportunityId) {
      await fastify.db.opportunityRepository.delete({ id: opportunityId });
    }
    if (dealId) {
      await getRepository(dataSource, DealActivity).delete({ dealId });
      await getRepository(dataSource, DealDistrict).delete({ dealId });
      await fastify.db.dealRepository.delete({ id: dealId });
    }
    if (personId) {
      await fastify.db.userRepository.delete({ personId });
      await fastify.db.personRepository.delete({ id: personId });
    }
    await fastify.close();
  });

  it("returns every activity and district as arrays", async () => {
    const row = await listed();

    expect(ids(row.activities)).toEqual(activityIds);
    expect(ids(row.location)).toEqual(districtIds);
  });

  it("keeps the full lists when filtered by one activity", async () => {
    const row = await listed(`&activity=${activityIds[0]}`);

    expect(ids(row.activities)).toEqual(activityIds);
    expect(ids(row.location)).toEqual(districtIds);
  });

  it("filters by deal activity and district with EXISTS, joining at most one to-many list per query", async () => {
    let row!: { id: number };
    const queries = await captureSql(async () => {
      row = await listed(
        `&activity=${activityIds[0]}&district=${districtIds[1]}`,
      );
    });

    expect(row.id).toBe(opportunityId);
    expect(queries.join("\n")).toContain("FROM deal_activity j");
    expect(maxToManyJoins(queries)).toBeLessThanOrEqual(1);
  });

  it("drops the opportunity when its deal lacks the filtered skill", async () => {
    const skill = await firstSeeded(getRepository(dataSource, Skill));
    const res = await list(`&activity=${activityIds[0]}&skill=${skill.id}`);

    expect(res.json().data.map((row: { id: number }) => row.id)).not.toContain(
      opportunityId,
    );
  });
});
