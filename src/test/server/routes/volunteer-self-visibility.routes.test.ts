import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getPostcode, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

type Caller = "volunteer" | "user" | "ngo" | "coordinator";
type VolunteerKey = "own" | "pool" | "owned";

describe("volunteer profiles: volunteers and users see only their own", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const searchTerm = `SelfOnly${suffix}`;
  let ngo: Agent;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const personIds: number[] = [];
  const dealIds: number[] = [];
  const cookies = {} as Record<Caller, string>;

  const get = (url: string, as: Caller) =>
    fastify.inject({
      method: "GET",
      url,
      cookies: { [accessCookieName]: cookies[as] },
    });

  const listOurs = async (as: Caller) => {
    const res = await get(
      `/volunteer?limit=50&filter[search]=${searchTerm}`,
      as,
    );
    expect(res.statusCode).toBe(200);
    const byId = new Map(
      Object.entries(volunteers).map(([key, v]) => [v.id, key]),
    );
    return (res.json().data as { id: number }[])
      .map(({ id }) => byId.get(id))
      .filter((key): key is VolunteerKey => key !== undefined)
      .sort();
  };

  async function savePerson(lastName: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: searchTerm, lastName }),
    );
    personIds.push(person.id);
    return person;
  }

  async function saveVolunteer(person: Person, ownerAgentId: number | null) {
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealIds.push(deal.id);
    return fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: deal.id, ownerAgentId }),
    );
  }

  async function login(caller: Caller, role: UserRole, person: Person) {
    const email = `self-only-${caller}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person.id,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookies[caller] = res.cookies.find(
      (c) => c.name === accessCookieName,
    )!.value;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    ngo = await fastify.db.agentRepository.save(
      new Agent({
        title: `Self only NGO ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );

    const ownPerson = await savePerson("own");
    volunteers.own = await saveVolunteer(ownPerson, null);
    volunteers.pool = await saveVolunteer(await savePerson("pool"), null);
    volunteers.owned = await saveVolunteer(await savePerson("owned"), ngo.id);

    await login("volunteer", UserRole.VOLUNTEER, ownPerson);
    await login("user", UserRole.USER, await savePerson("user"));
    const ngoPerson = await savePerson("ngo");
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: ngo.id,
        personId: ngoPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    await login("ngo", UserRole.AGENT, ngoPerson);
    await login("coordinator", UserRole.COORDINATOR, await savePerson("coord"));
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.volunteerRepository.delete({
      id: In(Object.values(volunteers).map(({ id }) => id)),
    });
    await fastify.db.dealRepository.delete({ id: In(dealIds) });
    await fastify.db.agentPersonRepository.delete({ agentId: ngo.id });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({ id: ngo.id });
    await fastify.close();
  });

  it.each(["", "/appreciation", "/doc", "/activity-log", "/communication"])(
    "a volunteer still loads their own profile%s",
    async (path) => {
      expect(
        (await get(`/volunteer/${volunteers.own.id}${path}`, "volunteer"))
          .statusCode,
      ).toBe(200);
    },
  );

  it.each(["pool", "owned"] as const)(
    "a volunteer gets 404 for another (%s) volunteer and its sub-routes",
    async (key) => {
      for (const path of ["", "/appreciation", "/doc"]) {
        expect(
          (await get(`/volunteer/${volunteers[key].id}${path}`, "volunteer"))
            .statusCode,
        ).toBe(404);
      }
    },
  );

  it("lists only the volunteer's own profile to a volunteer", async () => {
    expect(await listOurs("volunteer")).toEqual(["own"]);
  });

  it("lists nothing to a user without a profile, and hides profiles from them", async () => {
    expect(await listOurs("user")).toEqual([]);
    expect(
      (await get(`/volunteer/${volunteers.pool.id}`, "user")).statusCode,
    ).toBe(404);
  });

  it("keeps the pool and own volunteers visible to an NGO", async () => {
    expect(await listOurs("ngo")).toContain("owned");
    for (const key of ["pool", "owned", "own"] as const) {
      expect(
        (await get(`/volunteer/${volunteers[key].id}`, "ngo")).statusCode,
      ).toBe(200);
    }
  });

  it("keeps the coordinator's view (pool, not NGO-owned)", async () => {
    expect(await listOurs("coordinator")).toEqual(["own", "pool"]);
  });
});
