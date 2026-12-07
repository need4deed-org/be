import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentMembership,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { createVolunteerGroup } from "../../../server/utils/data/volunteer-group";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";
const { ACTIVE, PENDING } = AgentMembershipStatus;

type AgentKey = "home" | "sibling" | "outsider" | "inactive";
type Caller = "manager" | "member" | "coordinator";
type MembershipKey =
  | "manager"
  | "member"
  | "siblingActive"
  | "siblingPending"
  | "siblingManager"
  | "siblingManagerRequest"
  | "outsiderPending"
  | "inactivePending";

describe("group managers manage their group's memberships (be#1531)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let organization: Organization;
  let groupId: number;
  const agents = {} as Record<AgentKey, Agent>;
  const cookies = {} as Record<Caller, string>;
  const memberships = {} as Record<MembershipKey, AgentPerson>;
  const personIds: number[] = [];

  const call = (
    caller: Caller,
    method: "GET" | "PATCH" | "DELETE",
    url: string,
    payload?: object,
  ) =>
    fastify.inject({
      method,
      url,
      cookies: { [accessCookieName]: cookies[caller] },
      ...(payload ? { payload } : {}),
    });

  const listIds = async (caller: Caller, status = PENDING) => {
    const res = await call(caller, "GET", `/agent/membership?status=${status}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().data as ApiAgentMembership[]).map(({ id }) => id);
  };

  async function createPerson(name: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: name, lastName: `Group ${suffix}` }),
    );
    personIds.push(person.id);
    return person;
  }

  async function createMembership(
    key: MembershipKey,
    agent: AgentKey,
    role: AgentRoleType,
    status: AgentMembershipStatus,
    personId?: number,
  ) {
    memberships[key] = await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agents[agent].id,
        personId: personId ?? (await createPerson(key)).id,
        role,
        status,
      }),
    );
  }

  async function login(caller: Caller, role: UserRole, personId: number) {
    const email = `group-manager-${caller}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookies[caller] = res.cookies.find(({ name }) => name === accessCookieName)
      ?.value as string;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    organization = await fastify.db.organizationRepository.save(
      new Organization({ title: `Group Träger ${suffix}` }),
    );
    for (const key of [
      "home",
      "sibling",
      "outsider",
      "inactive",
    ] as AgentKey[]) {
      agents[key] = await fastify.db.agentRepository.save(
        new Agent({
          title: `Group ${key} ${suffix}`,
          engagementStatus:
            key === "inactive"
              ? AgentEngagementStatusType.INACTIVE
              : AgentEngagementStatusType.ACTIVE,
          organizationId: key === "outsider" ? undefined : organization.id,
        }),
      );
    }
    ({ id: groupId } = await createVolunteerGroup(
      fastify.db.volunteerGroupRepository.manager,
      { title: `Group ${suffix}`, organizationId: organization.id },
    ));

    const managerPerson = await createPerson("manager");
    const memberPerson = await createPerson("member");
    await createMembership(
      "manager",
      "home",
      AgentRoleType.MANAGER,
      ACTIVE,
      managerPerson.id,
    );
    await createMembership(
      "member",
      "home",
      AgentRoleType.SOCIAL_WORKER,
      ACTIVE,
      memberPerson.id,
    );
    await createMembership(
      "siblingActive",
      "sibling",
      AgentRoleType.SOCIAL_WORKER,
      ACTIVE,
    );
    await createMembership(
      "siblingPending",
      "sibling",
      AgentRoleType.VOLUNTEER_COORDINATOR,
      PENDING,
    );
    await createMembership(
      "siblingManager",
      "sibling",
      AgentRoleType.MANAGER,
      ACTIVE,
    );
    await createMembership(
      "siblingManagerRequest",
      "sibling",
      AgentRoleType.MANAGER,
      PENDING,
    );
    await createMembership(
      "inactivePending",
      "inactive",
      AgentRoleType.VOLUNTEER_COORDINATOR,
      PENDING,
    );
    await fastify.db.personRepository.update(
      memberships.siblingActive.personId,
      { phone: "+49 30 1234567", landline: "+49 30 7654321" },
    );
    await createMembership(
      "outsiderPending",
      "outsider",
      AgentRoleType.VOLUNTEER_COORDINATOR,
      PENDING,
    );

    await login("manager", UserRole.AGENT, managerPerson.id);
    await login("member", UserRole.AGENT, memberPerson.id);
    await login(
      "coordinator",
      UserRole.COORDINATOR,
      (await createPerson("coordinator")).id,
    );
  });

  afterAll(async () => {
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.volunteerGroupRepository.delete({ id: groupId });
    await fastify.db.agentRepository.delete({
      id: In(Object.values(agents).map(({ id }) => id)),
    });
    await fastify.db.organizationRepository.delete({ id: organization.id });
    await fastify.close();
  });

  describe("GET /user/me", () => {
    const groupsOf = async (caller: Caller) => {
      const res = await call(caller, "GET", "/user/me");
      expect(res.statusCode).toBe(200);
      return res.json().data.groupMemberships;
    };

    it("lists the group with its NGOs and the manager flag", async () => {
      const expected = {
        groupId,
        groupTitle: `Group ${suffix}`,
        agentIds: [agents.home.id, agents.sibling.id].sort((a, b) => a - b),
      };
      expect(await groupsOf("manager")).toEqual([
        { ...expected, isManager: true },
      ]);
      expect(await groupsOf("member")).toEqual([
        { ...expected, isManager: false },
      ]);
    });

    it("has no groups for staff", async () => {
      expect(await groupsOf("coordinator")).toBeUndefined();
    });
  });

  describe("GET /agent/membership", () => {
    it("lists only the memberships of the NGOs the manager manages", async () => {
      const pending = await listIds("manager");
      expect(pending).toContain(memberships.siblingPending.id);
      expect(pending).not.toContain(memberships.outsiderPending.id);
      expect(pending).not.toContain(memberships.inactivePending.id);

      const active = await listIds("manager", ACTIVE);
      expect(active).toEqual(
        expect.arrayContaining([
          memberships.manager.id,
          memberships.member.id,
          memberships.siblingActive.id,
        ]),
      );
    });

    it("gives managers names and emails, not phone numbers or addresses", async () => {
      const res = await call(
        "manager",
        "GET",
        `/agent/membership?status=${ACTIVE}`,
      );
      const row = (res.json().data as ApiAgentMembership[]).find(
        ({ id }) => id === memberships.siblingActive.id,
      );
      expect(row?.person).toMatchObject({
        firstName: "siblingActive",
        phone: null,
        landline: null,
      });
      expect(row?.person.address?.street).toBeUndefined();

      const staff = await call(
        "coordinator",
        "GET",
        `/agent/membership?status=${ACTIVE}`,
      );
      expect(
        (staff.json().data as ApiAgentMembership[]).find(
          ({ id }) => id === memberships.siblingActive.id,
        )?.person.phone,
      ).toBe("+49 30 1234567");
    });

    it("keeps listing every NGO for staff", async () => {
      expect(await listIds("coordinator")).toEqual(
        expect.arrayContaining([
          memberships.siblingPending.id,
          memberships.outsiderPending.id,
        ]),
      );
    });

    it("403s group members who aren't managers", async () => {
      expect(
        (await call("member", "GET", "/agent/membership")).statusCode,
      ).toBe(403);
    });
  });

  describe("PATCH and DELETE /agent/membership/:id", () => {
    it("lets the manager approve a pending request in a group NGO", async () => {
      const res = await call(
        "manager",
        "PATCH",
        `/agent/membership/${memberships.siblingPending.id}`,
        { status: ACTIVE },
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(
        await fastify.db.agentPersonRepository.findOneByOrFail({
          id: memberships.siblingPending.id,
        }),
      ).toMatchObject({ status: ACTIVE });
    });

    it("lets the manager remove a member of a group NGO", async () => {
      const res = await call(
        "manager",
        "DELETE",
        `/agent/membership/${memberships.siblingActive.id}`,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(
        await fastify.db.agentPersonRepository.existsBy({
          id: memberships.siblingActive.id,
        }),
      ).toBe(false);
    });

    it("404s memberships outside the group", async () => {
      const url = `/agent/membership/${memberships.outsiderPending.id}`;
      expect(
        (await call("manager", "PATCH", url, { status: ACTIVE })).statusCode,
      ).toBe(404);
      expect((await call("manager", "DELETE", url)).statusCode).toBe(404);
    });

    it("403s other managers' memberships and manager requests", async () => {
      for (const key of [
        "siblingManager",
        "siblingManagerRequest",
      ] as MembershipKey[]) {
        const url = `/agent/membership/${memberships[key].id}`;
        expect(
          (await call("manager", "PATCH", url, { status: ACTIVE })).statusCode,
        ).toBe(403);
        expect((await call("manager", "DELETE", url)).statusCode).toBe(403);
      }
    });

    it("404s memberships of an inactive group NGO", async () => {
      const url = `/agent/membership/${memberships.inactivePending.id}`;
      expect((await call("manager", "DELETE", url)).statusCode).toBe(404);
    });

    it("403s the manager's own membership", async () => {
      const url = `/agent/membership/${memberships.manager.id}`;
      expect(
        (await call("manager", "PATCH", url, { status: PENDING })).statusCode,
      ).toBe(403);
      expect((await call("manager", "DELETE", url)).statusCode).toBe(403);
    });

    it("403s group members who aren't managers", async () => {
      expect(
        (
          await call(
            "member",
            "DELETE",
            `/agent/membership/${memberships.manager.id}`,
          )
        ).statusCode,
      ).toBe(403);
    });
  });
});
