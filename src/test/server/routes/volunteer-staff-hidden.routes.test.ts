import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AppreciationStatusType,
  UserRole,
  VolunteerStateAppreciationType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import VolunteerAgentLink from "../../../data/entity/volunteer/volunteer-agent-link.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { ensureNeed4deedAgent } from "../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

type Caller = "coordinator" | "admin" | "ngo";
type VolunteerKey =
  | "platform"
  | "ownedByNgo"
  | "ownedByNeed4deed"
  | "linkedToNgo";

describe("NGO-owned volunteers hidden from staff (be#1457)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const searchTerm = `StaffHidden${suffix}`;
  let ngo: Agent;
  let need4deedAgentId: number;
  let districtId: number;
  let address: Address;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  const cookies = {} as Record<Caller, string>;

  const get = (url: string, as: Caller) =>
    fastify.inject({
      method: "GET",
      url,
      cookies: { [accessCookieName]: cookies[as] },
    });

  const ours = (ids: number[]) => {
    const byId = new Map(
      Object.entries(volunteers).map(([key, v]) => [v.id, key]),
    );
    return ids
      .map((id) => byId.get(id))
      .filter((key): key is VolunteerKey => key !== undefined)
      .sort();
  };

  const listOurs = async (query: string, as: Caller) => {
    const res = await get(`/volunteer?limit=50&${query}`, as);
    expect(res.statusCode).toBe(200);
    return ours((res.json().data as { id: number }[]).map(({ id }) => id));
  };

  beforeAll(async () => {
    need4deedAgentId = await ensureNeed4deedAgent();
    fastify = await createServer();
    await fastify.ready();

    const [geocoded]: { districtId: number; postcodeId: number }[] =
      await fastify.db.districtRepository.manager.query(
        `SELECT dp.district_id AS "districtId", p.id AS "postcodeId"
           FROM district_postcode dp
           JOIN postcode p ON p.id = dp.postcode_id
          WHERE p.latitude IS NOT NULL AND p.longitude IS NOT NULL
          ORDER BY dp.id
          LIMIT 1`,
      );
    districtId = geocoded.districtId;
    address = await fastify.db.agentRepository.manager
      .getRepository(Address)
      .save(new Address({ postcodeId: geocoded.postcodeId }));

    ngo = await fastify.db.agentRepository.save(
      new Agent({
        title: `Staff hidden NGO ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );

    const owners: Record<VolunteerKey, number | null> = {
      platform: null,
      ownedByNgo: ngo.id,
      ownedByNeed4deed: need4deedAgentId,
      linkedToNgo: null,
    };
    for (const key of Object.keys(owners) as VolunteerKey[]) {
      const person = await fastify.db.personRepository.save(
        new Person({
          firstName: searchTerm,
          lastName: key,
          addressId: address.id,
        }),
      );
      persons.push(person);
      const deal = await fastify.db.dealRepository.save(
        new Deal({
          type: DealType.VOLUNTEER,
          postcodeId: geocoded.postcodeId,
        }),
      );
      deals.push(deal);
      volunteers[key] = await fastify.db.volunteerRepository.save(
        new Volunteer({
          personId: person.id,
          dealId: deal.id,
          ownerAgentId: owners[key],
        }),
      );
    }
    await fastify.db.agentRepository.manager
      .getRepository(VolunteerAgentLink)
      .save(
        new VolunteerAgentLink({
          volunteerId: volunteers.linkedToNgo.id,
          agentId: ngo.id,
        }),
      );

    const pwHash = await hashPassword(PASSWORD);
    const roles: Record<Caller, UserRole> = {
      coordinator: UserRole.COORDINATOR,
      admin: UserRole.ADMIN,
      ngo: UserRole.AGENT,
    };
    for (const caller of Object.keys(roles) as Caller[]) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Caller", lastName: `${caller}${suffix}` }),
      );
      persons.push(person);
      if (caller === "ngo") {
        await fastify.db.agentPersonRepository.save(
          new AgentPerson({
            agentId: ngo.id,
            personId: person.id,
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
      }
      const email = `staff-hidden-${caller}-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role: roles[caller],
          isActive: true,
          personId: person.id,
        }),
      );
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[caller] = res.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;
    }
  });

  afterAll(async () => {
    if (!fastify) {
      return;
    }
    const personIds = persons.map(({ id }) => id);
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.volunteerRepository.delete({
      id: In(Object.values(volunteers).map(({ id }) => id)),
    });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    await fastify.db.agentPersonRepository.delete({ agentId: ngo.id });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({ id: ngo.id });
    await fastify.db.agentRepository.manager
      .getRepository(Address)
      .delete({ id: address.id });
    await fastify.close();
  });

  describe("GET /volunteer", () => {
    it.each<Caller>(["coordinator", "admin"])(
      "lists only volunteers need4deed may see to %s",
      async (as) => {
        expect(await listOurs(`filter[search]=${searchTerm}`, as)).toEqual(
          ["linkedToNgo", "ownedByNeed4deed", "platform"].sort(),
        );
      },
    );

    it("keeps the hidden volunteer out of the count", async () => {
      const res = await get(
        `/volunteer?limit=50&filter[search]=${searchTerm}`,
        "coordinator",
      );
      expect(res.json().count).toBe(3);
    });

    it("still lists the NGO's own volunteer to the NGO", async () => {
      expect(await listOurs(`filter[search]=${searchTerm}`, "ngo")).toContain(
        "ownedByNgo",
      );
    });

    it("lists nothing owned by the NGO when staff filter by its owner", async () => {
      expect(
        await listOurs(`filter[ownerAgent]=${ngo.id}`, "coordinator"),
      ).toEqual(["linkedToNgo"]);
    });

    it("lists need4deed's own volunteers when staff filter by need4deed's NGO", async () => {
      expect(
        await listOurs(
          `filter[ownerAgent]=${need4deedAgentId}&filter[search]=${searchTerm}`,
          "admin",
        ),
      ).toEqual(["ownedByNeed4deed"]);
    });

    it("doesn't find the hidden volunteer by its owner NGO's title", async () => {
      expect(
        await listOurs(
          `filter[search]=Staff hidden NGO ${suffix}`,
          "coordinator",
        ),
      ).not.toContain("ownedByNgo");
    });
  });

  describe("/volunteer/:id and its sub-routes", () => {
    const send = (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      key: VolunteerKey,
      path: string,
      as: Caller,
      payload?: object,
    ) =>
      fastify.inject({
        method,
        url: `/volunteer/${volunteers[key].id}${path}`,
        payload,
        cookies: { [accessCookieName]: cookies[as] },
      });

    const SUB_ROUTES = [
      "",
      "/opportunity-linked",
      "/appreciation",
      "/activity-log",
      "/events",
      "/doc",
      "/communication",
      "/recommended-opportunities",
    ];

    it.each<Caller>(["coordinator", "admin"])(
      "404s every read of the hidden volunteer for %s",
      async (as) => {
        for (const path of SUB_ROUTES) {
          const res = await send("GET", "ownedByNgo", path, as);
          expect(res.statusCode, path).toBe(404);
        }
      },
    );

    it.each<Caller>(["coordinator", "admin"])(
      "404s edits and deletion of the hidden volunteer for %s",
      async (as) => {
        const patch = await send("PATCH", "ownedByNgo", "", as, {
          infoAbout: "edited by staff",
        });
        const appreciation = await send(
          "POST",
          "ownedByNgo",
          "/appreciation",
          as,
          {
            title: VolunteerStateAppreciationType.T_SHIRT,
            status: AppreciationStatusType.PENDING,
            dateDue: "2026-12-31T00:00:00.000Z",
          },
        );
        const deletion = await send("DELETE", "ownedByNgo", "", as);
        expect(patch.statusCode).toBe(404);
        expect(appreciation.statusCode).toBe(404);
        expect(deletion.statusCode).toBe(404);
        expect(
          await fastify.db.volunteerRepository.existsBy({
            id: volunteers.ownedByNgo.id,
          }),
        ).toBe(true);
      },
    );

    it.each<VolunteerKey>(["platform", "ownedByNeed4deed", "linkedToNgo"])(
      "still opens the %s volunteer for staff",
      async (key) => {
        for (const as of ["coordinator", "admin"] as const) {
          expect((await send("GET", key, "", as)).statusCode).toBe(200);
          expect((await send("GET", key, "/appreciation", as)).statusCode).toBe(
            200,
          );
        }
      },
    );

    it("still opens the NGO's own volunteer for the NGO", async () => {
      expect((await send("GET", "ownedByNgo", "", "ngo")).statusCode).toBe(200);
    });
  });

  describe("PATCH /volunteer/:id ownerAgentId on a hidden volunteer", () => {
    let otherNgo: Agent;

    beforeAll(async () => {
      otherNgo = await fastify.db.agentRepository.save(
        new Agent({ title: `Staff hidden other NGO ${suffix}` }),
      );
    });

    afterAll(async () => {
      await fastify.db.volunteerRepository.update(volunteers.ownedByNgo.id, {
        ownerAgentId: ngo.id,
      });
      await fastify.db.agentRepository.delete({ id: otherNgo.id });
    });

    const patch = (as: Caller, payload: object) =>
      fastify.inject({
        method: "PATCH",
        url: `/volunteer/${volunteers.ownedByNgo.id}`,
        payload,
        cookies: { [accessCookieName]: cookies[as] },
      });
    const currentOwner = async () =>
      (
        await fastify.db.volunteerRepository.findOneByOrFail({
          id: volunteers.ownedByNgo.id,
        })
      ).ownerAgentId;

    it("lets an admin reassign it to another NGO without seeing the profile", async () => {
      const res = await patch("admin", { ownerAgentId: otherNgo.id });
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toBeUndefined();
      expect(await currentOwner()).toBe(otherNgo.id);

      const back = await patch("admin", { ownerAgentId: ngo.id });
      expect(back.json().data).toBeUndefined();
      expect(await currentOwner()).toBe(ngo.id);
    });

    it("404s an owner change sent along with other fields", async () => {
      const res = await patch("admin", {
        ownerAgentId: otherNgo.id,
        infoAbout: "edited by staff",
      });
      expect(res.statusCode).toBe(404);
      expect(await currentOwner()).toBe(ngo.id);
    });

    it("404s an owner change from a coordinator", async () => {
      const res = await patch("coordinator", { ownerAgentId: null });
      expect(res.statusCode).toBe(404);
      expect(await currentOwner()).toBe(ngo.id);
    });

    it("returns the profile once an admin hands it back to need4deed", async () => {
      const res = await patch("admin", { ownerAgentId: null });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.id).toBe(volunteers.ownedByNgo.id);
      expect(res.json().data.ownerAgentId).toBeNull();
      await fastify.db.volunteerRepository.update(volunteers.ownedByNgo.id, {
        ownerAgentId: ngo.id,
      });
    });
  });

  describe("GET /volunteer/map", () => {
    it.each<Caller>(["coordinator", "admin"])(
      "leaves the hidden volunteer off the markers for %s",
      async (as) => {
        const res = await get(
          `/volunteer/map?districtId=${districtId}&language=de`,
          as,
        );
        expect(res.statusCode).toBe(200);
        const ids = (
          res.json().data.markers as { children: { id: number }[] }[]
        ).flatMap(({ children }) => children.map(({ id }) => id));
        expect(ours(ids)).toEqual(
          ["linkedToNgo", "ownedByNeed4deed", "platform"].sort(),
        );
      },
    );
  });
});
