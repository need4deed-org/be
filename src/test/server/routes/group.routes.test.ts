import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AgentTrustType,
  AppreciationStatusType,
  EntityTableName,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateAppreciationType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  accessCookieName,
  titleOrphanageAgent,
} from "../../../config/constants";
import Comment from "../../../data/entity/comment.entity";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getPostcode, hashPassword } from "../../../data/utils";
import logger from "../../../logger";
import { createServer } from "../../../server";
import { renameDomainOrganization } from "../../../server/utils/data/ensure-domain-organization";
import { erasedEmailFor } from "../../../server/utils/data/erase-person-pii";
import { linkAgentToDomainOrganization } from "../../../server/utils/data/link-agent-organization";
import { createVolunteerGroup } from "../../../server/utils/data/volunteer-group";
import {
  createAgentForPerson,
  joinAgent,
} from "../../../server/utils/data/write-agent-registration";
import { ensureNeed4deedAgent } from "../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

describe("groups: admin CRUD, group-scoped coordinator access, and removal", () => {
  let fastify: FastifyInstance;
  let adminCookie: string;
  let n4dCoordinatorCookie: string;
  let plainVolunteerCookie: string;
  let orphanageAgent: Agent;
  let defaultPostcodeId: number;

  const createdGroupIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdVolunteerIds: number[] = [];
  const createdOpportunityIds: number[] = [];
  const createdDealIds: number[] = [];
  const createdAgentIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPersonIds: number[] = [];
  const createdAddressIds: number[] = [];

  async function createPerson(label: string) {
    const suffix = randomNumericSuffix();
    const address = await fastify.db.agentRepository.manager.save(
      new Address({
        street: `Group Str ${suffix}`,
        city: "Berlin",
        postcodeId: defaultPostcodeId,
      }),
    );
    createdAddressIds.push(address.id);
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: label,
        lastName: `Tester-${suffix}`,
        email: `${label.toLowerCase()}-${suffix}@group-test.need4deed.org`,
        phone: `+4930${suffix.slice(0, 7)}`,
        addressId: address.id,
      }),
    );
    createdPersonIds.push(person.id);
    return person;
  }

  async function createAccount(role: UserRole, label: string = role) {
    const suffix = randomNumericSuffix();
    const person = await createPerson(label);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `grp-${role}-${suffix}@group-test.need4deed.org`,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person.id,
      }),
    );
    createdUserIds.push(user.id);
    return { user, person };
  }

  async function login(user: User): Promise<string> {
    const response = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: user.email, password: PASSWORD },
    });
    const cookie = response.cookies.find(
      ({ name }) => name === accessCookieName,
    );
    if (!cookie) {
      throw new Error(`login failed for ${user.email}: ${response.statusCode}`);
    }
    return cookie.value;
  }

  async function createOrg(label: string) {
    const suffix = randomNumericSuffix();
    const org = await fastify.db.organizationRepository.save(
      new Organization({ title: `${label}-${suffix}` }),
    );
    createdOrgIds.push(org.id);
    return org;
  }

  async function createAgent(label: string, organizationId?: number) {
    const suffix = randomNumericSuffix();
    const address = await fastify.db.agentRepository.manager.save(
      new Address({
        street: `Agent Str ${suffix}`,
        city: "Berlin",
        postcodeId: defaultPostcodeId,
      }),
    );
    createdAddressIds.push(address.id);
    const agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `${label}-${suffix}`,
        organizationId,
        addressId: address.id,
      }),
    );
    createdAgentIds.push(agent.id);
    return agent;
  }

  async function createVolunteer(
    label: string,
    ownerAgentId: number | null,
    withLogin = false,
  ) {
    const suffix = randomNumericSuffix();
    const person = await createPerson(label);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: defaultPostcodeId }),
    );
    createdDealIds.push(deal.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({
        personId: person.id,
        dealId: deal.id,
        ownerAgentId,
        statusEngagement: VolunteerStateEngagementType.AVAILABLE,
        infoAbout: `About ${label} ${suffix}`,
      }),
    );
    createdVolunteerIds.push(volunteer.id);
    let user: User | undefined;
    if (withLogin) {
      user = await fastify.db.userRepository.save(
        new User({
          email: `vol-${suffix}@group-test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.VOLUNTEER,
          isActive: true,
          personId: person.id,
        }),
      );
      createdUserIds.push(user.id);
    }
    return { volunteer, person, user };
  }

  async function createOpportunity(label: string, agentId: number) {
    const suffix = randomNumericSuffix();
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId: defaultPostcodeId }),
    );
    createdDealIds.push(deal.id);
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `${label}-${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.SEARCHING,
        agentId,
        dealId: deal.id,
      }),
    );
    createdOpportunityIds.push(opportunity.id);
    return opportunity;
  }

  function inject(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    cookie?: string,
    payload?: object,
  ) {
    return fastify.inject({
      method,
      url,
      payload,
      cookies: cookie ? { [accessCookieName]: cookie } : undefined,
    });
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const postcode = await getPostcode("10115");
    if (!postcode) {
      throw new Error("Seeded postcode 10115 not found.");
    }
    defaultPostcodeId = postcode.id;
    orphanageAgent = await fastify.db.agentRepository.findOneOrFail({
      where: { title: titleOrphanageAgent },
      order: { id: "ASC" },
    });

    adminCookie = await login(
      (await createAccount(UserRole.ADMIN, "Admin")).user,
    );
    n4dCoordinatorCookie = await login(
      (await createAccount(UserRole.COORDINATOR, "N4DCoord")).user,
    );
    plainVolunteerCookie = await login(
      (await createAccount(UserRole.VOLUNTEER, "PlainVol")).user,
    );
  });

  afterAll(async () => {
    if (createdGroupIds.length) {
      await fastify.db.volunteerGroupRepository.delete({
        id: In(createdGroupIds),
      });
    }
    if (createdOrgIds.length) {
      await fastify.db.volunteerGroupRepository.delete({
        organizationId: In(createdOrgIds),
      });
    }
    if (createdAgentIds.length) {
      await fastify.db.volunteerGroupRepository.delete({
        agentId: In(createdAgentIds),
      });
    }
    if (createdOpportunityIds.length) {
      await fastify.db.opportunityVolunteerRepository.delete({
        opportunityId: In(createdOpportunityIds),
      });
      await fastify.db.commentRepository.delete({
        entityId: In(createdOpportunityIds),
      });
      await fastify.db.opportunityRepository.delete({
        id: In(createdOpportunityIds),
      });
    }
    if (createdVolunteerIds.length) {
      await fastify.db.opportunityVolunteerRepository.delete({
        volunteerId: In(createdVolunteerIds),
      });
      await fastify.db.commentRepository.delete({
        entityId: In(createdVolunteerIds),
      });
      await fastify.db.volunteerRepository.delete({
        id: In(createdVolunteerIds),
      });
    }
    if (createdDealIds.length) {
      await fastify.db.dealRepository.delete({ id: In(createdDealIds) });
    }
    if (createdAgentIds.length) {
      await fastify.db.agentPersonRepository.delete({
        agentId: In(createdAgentIds),
      });
      await fastify.db.agentRepository.delete({ id: In(createdAgentIds) });
    }
    if (createdOrgIds.length) {
      await fastify.db.organizationRepository.delete({ id: In(createdOrgIds) });
    }
    if (createdUserIds.length) {
      await fastify.db.commentRepository.delete({
        userId: In(createdUserIds),
      });
      await fastify.db.userRepository.delete({ id: In(createdUserIds) });
    }
    if (createdPersonIds.length) {
      await fastify.db.personRepository.delete({ id: In(createdPersonIds) });
    }
    if (createdAddressIds.length) {
      await fastify.db.agentRepository.manager.delete(Address, {
        id: In(createdAddressIds),
      });
    }
    await fastify.close();
  });

  describe("ADMIN-only CRUD on /group", () => {
    it("rejects non-admin callers on every group endpoint", async () => {
      const agent = await createAgent("AuthCheckAgent");
      const created = await inject("POST", "/group", adminCookie, {
        title: "Auth Check Group",
        agentId: agent.id,
      });
      expect(created.statusCode).toBe(201);
      const groupId = created.json().data.id;
      createdGroupIds.push(groupId);

      for (const cookie of [n4dCoordinatorCookie, plainVolunteerCookie]) {
        expect((await inject("GET", "/group", cookie)).statusCode).toBe(403);
        expect(
          (await inject("GET", `/group/${groupId}`, cookie)).statusCode,
        ).toBe(403);
        expect(
          (
            await inject("POST", "/group", cookie, {
              title: "Nope",
              agentId: agent.id,
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject("PATCH", `/group/${groupId}`, cookie, {
              title: "Nope",
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (await inject("DELETE", `/group/${groupId}`, cookie)).statusCode,
        ).toBe(403);
      }

      expect((await inject("GET", "/group")).statusCode).toBe(401);
    });

    it("creates, lists, fetches, renames, and validates scope rules for Träger and Einrichtung groups", async () => {
      const infoSpy = vi.spyOn(logger, "info");
      const org = await createOrg("TrägerGroup");
      const orgAgentA = await createAgent("TrägerAgentA", org.id);
      const orgAgentB = await createAgent("TrägerAgentB", org.id);
      const soloAgent = await createAgent("SoloAgent");

      await createVolunteer("OrgVolA", orgAgentA.id);
      await createVolunteer("OrgVolB", orgAgentB.id);
      await createOpportunity("OrgOppA", orgAgentA.id);
      const { person: orgManager } = await createAccount(
        UserRole.AGENT,
        "OrgMgr",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgentA.id,
          personId: orgManager.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const { person: childAgentUser } = await createAccount(
        UserRole.AGENT,
        "ChildCoord",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgentB.id,
          personId: childAgentUser.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      // Invalid POST payloads
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "Both Scopes",
            organizationId: org.id,
            agentId: soloAgent.id,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await inject("POST", "/group", adminCookie, { title: "No Scope" }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "   ",
            agentId: soloAgent.id,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "Missing Org",
            organizationId: 999999999,
          })
        ).statusCode,
      ).toBe(404);

      // Create Träger group
      const orgPost = await inject("POST", "/group", adminCookie, {
        title: "  Träger Alpha  ",
        organizationId: org.id,
      });
      expect(orgPost.statusCode).toBe(201);
      const orgGroup = orgPost.json().data;
      createdGroupIds.push(orgGroup.id);
      expect(orgGroup).toMatchObject({
        title: "Träger Alpha",
        organizationId: org.id,
        organizationTitle: org.title,
        agentId: null,
        agentTitle: null,
        counts: { volunteers: 2, opportunities: 1, accounts: 2 },
      });

      // Duplicate & overlapping scope conflicts
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "Dup Org",
            organizationId: org.id,
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "Overlap Child Agent",
            agentId: orgAgentA.id,
          })
        ).statusCode,
      ).toBe(409);

      // Create single-Einrichtung group
      const agentPost = await inject("POST", "/group", adminCookie, {
        title: "Einrichtung Beta",
        agentId: soloAgent.id,
      });
      expect(agentPost.statusCode).toBe(201);
      const agentGroup = agentPost.json().data;
      createdGroupIds.push(agentGroup.id);
      expect(agentGroup).toMatchObject({
        title: "Einrichtung Beta",
        organizationId: null,
        organizationTitle: null,
        agentId: soloAgent.id,
        agentTitle: soloAgent.title,
        counts: { volunteers: 0, opportunities: 0, accounts: 0 },
      });

      // List and get
      const listRes = await inject("GET", "/group", adminCookie);
      expect(listRes.statusCode).toBe(200);
      const listedIds = listRes.json().data.map((g: { id: number }) => g.id);
      expect(listedIds).toContain(orgGroup.id);
      expect(listedIds).toContain(agentGroup.id);

      const getRes = await inject("GET", `/group/${orgGroup.id}`, adminCookie);
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().data.counts).toEqual({
        volunteers: 2,
        opportunities: 1,
        accounts: 2,
      });

      // DELETE /agent/:id returns 409 Conflict for an agent belonging to a group
      expect(
        (await inject("DELETE", `/agent/${soloAgent.id}`, adminCookie))
          .statusCode,
      ).toBe(409);

      // Cannot create a group for need4deed's own agent or an org containing it
      const need4deedAgentId = await ensureNeed4deedAgent();
      expect(
        (
          await inject("POST", "/group", adminCookie, {
            title: "Need4Deed Pool Group",
            agentId: need4deedAgentId,
          })
        ).statusCode,
      ).toBe(400);

      const n4dHostOrg = await createOrg("N4DHostOrg");
      const n4dPrevOrgId = (
        await fastify.db.agentRepository.findOneByOrFail({
          id: need4deedAgentId,
        })
      ).organizationId;
      await fastify.db.agentRepository.update(
        { id: need4deedAgentId },
        { organizationId: n4dHostOrg.id },
      );
      try {
        expect(
          (
            await inject("POST", "/group", adminCookie, {
              title: "Org Containing N4D",
              organizationId: n4dHostOrg.id,
            })
          ).statusCode,
        ).toBe(400);
      } finally {
        await fastify.db.agentRepository.update(
          { id: need4deedAgentId },
          { organizationId: n4dPrevOrgId },
        );
      }

      // renameDomainOrganization does not crash with FK RESTRICT when a stale org has a group
      const staleDomain = `stale-grp-${randomNumericSuffix()}.de`;
      const staleOrg = await fastify.db.organizationRepository.save(
        new Organization({ title: staleDomain, website: staleDomain }),
      );
      createdOrgIds.push(staleOrg.id);
      const staleGroupRes = await inject("POST", "/group", adminCookie, {
        title: "Stale Org Group",
        organizationId: staleOrg.id,
      });
      expect(staleGroupRes.statusCode).toBe(201);
      const staleGroupId = staleGroupRes.json().data.id;
      createdGroupIds.push(staleGroupId);
      await expect(
        fastify.db.organizationRepository.manager.transaction((manager) =>
          renameDomainOrganization(manager, staleDomain, "gmail.com"),
        ),
      ).resolves.toBeUndefined();
      expect(
        await fastify.db.organizationRepository.existsBy({ id: staleOrg.id }),
      ).toBe(true);

      // Automatic domain linking skips organizations that already have a group
      const groupedDomain = `grouped-traeger-${randomNumericSuffix()}.de`;
      const groupedOrg = await fastify.db.organizationRepository.save(
        new Organization({
          title: `GroupedOrg-${randomNumericSuffix()}`,
          website: `https://${groupedDomain}`,
        }),
      );
      createdOrgIds.push(groupedOrg.id);
      const groupedOrgRes = await inject("POST", "/group", adminCookie, {
        title: "Domain Protected Org Group",
        organizationId: groupedOrg.id,
      });
      expect(groupedOrgRes.statusCode).toBe(201);
      createdGroupIds.push(groupedOrgRes.json().data.id);

      const autoLinkAgent = await createAgent("AutoLinkCandidate");
      const autoLinkPerson = await createPerson("AutoLinkMember");
      const autoLinkUser = await fastify.db.userRepository.save(
        new User({
          email: `member-${randomNumericSuffix()}@${groupedDomain}`,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: autoLinkPerson.id,
        }),
      );
      createdUserIds.push(autoLinkUser.id);
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: autoLinkAgent.id,
          personId: autoLinkPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      // Auto-link skips organizations with a group
      expect(
        await linkAgentToDomainOrganization(
          fastify.db.agentRepository.manager,
          autoLinkAgent.id,
        ),
      ).toBe(false);
      expect(
        (
          await fastify.db.agentRepository.findOneByOrFail({
            id: autoLinkAgent.id,
          })
        ).organizationId,
      ).toBeNull();

      // Explicit organizationId on public registration into a grouped org stays PENDING
      const explicitRegPerson = await createPerson("ExplicitReg");
      const explicitRegResult = await createAgentForPerson(
        explicitRegPerson.id,
        {
          title: `ExplicitRegAgent-${randomNumericSuffix()}`,
          organizationId: groupedOrg.id,
        },
      );
      createdAgentIds.push(explicitRegResult.agentId);
      expect(explicitRegResult.membershipStatus).toBe(
        AgentMembershipStatus.PENDING,
      );

      // Rename only on PATCH
      expect(
        (
          await inject("PATCH", `/group/${orgGroup.id}`, adminCookie, {
            title: "Bad Patch",
            agentId: soloAgent.id,
          })
        ).statusCode,
      ).toBe(400);

      const patchRes = await inject(
        "PATCH",
        `/group/${orgGroup.id}`,
        adminCookie,
        { title: "Träger Alpha Renamed" },
      );
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json().data.title).toBe("Träger Alpha Renamed");

      expect(
        infoSpy.mock.calls.some(
          ([msg]) =>
            typeof msg === "string" &&
            msg.includes(`created group ${orgGroup.id}`),
        ),
      ).toBe(true);
      expect(
        infoSpy.mock.calls.some(
          ([msg]) =>
            typeof msg === "string" &&
            msg.includes(`renamed group ${orgGroup.id}`),
        ),
      ).toBe(true);
      infoSpy.mockRestore();
    });
  });

  describe("group-scoped coordinator access", () => {
    it("limits a Träger group coordinator (agent_person) to the Träger's volunteers and opportunities while leaving need4deed coordinators unrestricted", async () => {
      const org = await createOrg("ScopedTräger");
      const orgAgent1 = await createAgent("ScopedAgent1", org.id);
      const orgAgent2 = await createAgent("ScopedAgent2", org.id);
      const outsideAgent = await createAgent("OutsideAgent");

      const groupRes = await inject("POST", "/group", adminCookie, {
        title: "Scoped Träger Group",
        organizationId: org.id,
      });
      expect(groupRes.statusCode).toBe(201);
      createdGroupIds.push(groupRes.json().data.id);

      const { volunteer: groupVol1, person: groupVol1Person } =
        await createVolunteer("GroupVol1", orgAgent1.id);
      const { volunteer: groupVol2 } = await createVolunteer(
        "GroupVol2",
        orgAgent2.id,
      );
      const { volunteer: platformVol } = await createVolunteer(
        "PlatformVol",
        null,
      );
      const { volunteer: outsideVol } = await createVolunteer(
        "OutsideVol",
        outsideAgent.id,
      );

      const groupOpp1 = await createOpportunity("GroupOpp1", orgAgent1.id);
      const groupOpp2 = await createOpportunity("GroupOpp2", orgAgent2.id);
      const outsideOpp = await createOpportunity("OutsideOpp", outsideAgent.id);

      // Group coordinator via agent_person on one of the Träger's agents (non-manager)
      const { user: orgCoordAgent, person: orgCoordAgentPerson } =
        await createAccount(UserRole.AGENT, "OrgCoordAgent");
      const orgCoordMembership = await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent1.id,
          personId: orgCoordAgentPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const orgCoordAgentCookie = await login(orgCoordAgent);

      // Group admin (MANAGER) via agent_person
      const { user: orgManager, person: orgManagerPerson } =
        await createAccount(UserRole.AGENT, "OrgGroupMgr");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent1.id,
          personId: orgManagerPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const orgManagerCookie = await login(orgManager);

      // Need4deed COORDINATOR with an agent_person row in the group must NOT be limited to the group
      const { user: n4dCoordInGroup, person: n4dCoordInGroupPerson } =
        await createAccount(UserRole.COORDINATOR, "N4DCoordInGroup");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent1.id,
          personId: n4dCoordInGroupPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const n4dCoordInGroupCookie = await login(n4dCoordInGroup);

      // Need4deed coordinator still sees platform volunteers and outside opportunities
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${platformVol.id}`,
            n4dCoordInGroupCookie,
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/opportunity/${outsideOpp.id}`,
            n4dCoordInGroupCookie,
          )
        ).statusCode,
      ).toBe(200);

      for (const cookie of [orgCoordAgentCookie, orgManagerCookie]) {
        // GET /volunteer lists group volunteers (unmasked) and keeps plain-NGO visibility (no non-sharing outside volunteers)
        const volList = await inject("GET", "/volunteer?limit=100", cookie);
        expect(volList.statusCode).toBe(200);
        const volIds = volList.json().data.map((v: { id: number }) => v.id);
        expect(volIds).toEqual(
          expect.arrayContaining([groupVol1.id, groupVol2.id]),
        );
        expect(volIds).not.toContain(outsideVol.id);

        // GET /volunteer/:id unmasked for own group, 200 masked for platform, 404 for non-sharing outside
        const ownVolRes = await inject(
          "GET",
          `/volunteer/${groupVol1.id}`,
          cookie,
        );
        expect(ownVolRes.statusCode).toBe(200);
        expect(ownVolRes.json().data.person.firstName).toBe(
          groupVol1Person.firstName,
        );
        const platformVolRes = await inject(
          "GET",
          `/volunteer/${platformVol.id}`,
          cookie,
        );
        expect(platformVolRes.statusCode).toBe(200);
        expect(platformVolRes.json().data.person.firstName).not.toBe(
          "PlatformVol",
        );
        expect(
          (await inject("GET", `/volunteer/${outsideVol.id}`, cookie))
            .statusCode,
        ).toBe(404);

        // PATCH /volunteer/:id allowed for own group, 403 for platform, 404 for outside
        const patchOwnVol = await inject(
          "PATCH",
          `/volunteer/${groupVol1.id}`,
          cookie,
          { infoAbout: "Updated by group coordinator" },
        );
        expect(patchOwnVol.statusCode).toBe(200);
        expect(
          (
            await inject("PATCH", `/volunteer/${platformVol.id}`, cookie, {
              infoAbout: "Should fail",
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject("PATCH", `/volunteer/${outsideVol.id}`, cookie, {
              infoAbout: "Should fail",
            })
          ).statusCode,
        ).toBe(404);

        // GET /opportunity lists ONLY the group's opportunities
        const oppList = await inject("GET", "/opportunity?limit=100", cookie);
        expect(oppList.statusCode).toBe(200);
        const oppIds = oppList.json().data.map((o: { id: number }) => o.id);
        expect(oppIds).toEqual(
          expect.arrayContaining([groupOpp1.id, groupOpp2.id]),
        );
        expect(oppIds).not.toContain(outsideOpp.id);

        // GET & PATCH /opportunity/:id allowed for group, 404 for outside
        expect(
          (await inject("GET", `/opportunity/${groupOpp1.id}`, cookie))
            .statusCode,
        ).toBe(200);
        expect(
          (await inject("GET", `/opportunity/${outsideOpp.id}`, cookie))
            .statusCode,
        ).toBe(404);
        expect(
          (
            await inject("PATCH", `/opportunity/${groupOpp2.id}`, cookie, {
              title: "Group Opp2 Renamed",
            })
          ).statusCode,
        ).toBe(204);
        expect(
          (
            await inject("PATCH", `/opportunity/${outsideOpp.id}`, cookie, {
              title: "Should fail",
            })
          ).statusCode,
        ).toBe(404);

        // Matching: cannot match an out-of-group volunteer or opportunity, or pass emailNote
        expect(
          (
            await inject("POST", "/opportunity-volunteer", cookie, {
              opportunityId: groupOpp1.id,
              volunteerId: platformVol.id,
              status: OpportunityVolunteerStatusType.MATCHED,
            })
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject("POST", "/opportunity-volunteer", cookie, {
              opportunityId: outsideOpp.id,
              volunteerId: groupVol1.id,
              status: OpportunityVolunteerStatusType.MATCHED,
            })
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject("POST", "/opportunity-volunteer", cookie, {
              opportunityId: groupOpp1.id,
              volunteerId: groupVol1.id,
              status: OpportunityVolunteerStatusType.MATCHED,
              emailNote: "Not allowed for AGENT role",
            })
          ).statusCode,
        ).toBe(400);
      }

      // Non-manager cannot self-promote to MANAGER via PATCH /agent/:id/contact/:membershipId
      expect(
        (
          await inject(
            "PATCH",
            `/agent/${orgAgent1.id}/contact/${orgCoordMembership.id}`,
            orgCoordAgentCookie,
            { role: AgentRoleType.MANAGER },
          )
        ).statusCode,
      ).toBe(403);

      // Non-manager cannot DELETE volunteers or opportunities; manager can
      const { volunteer: deletableVol } = await createVolunteer(
        "DeletableGroupVol",
        orgAgent2.id,
      );
      const deletableOpp = await createOpportunity(
        "DeletableGroupOpp",
        orgAgent2.id,
      );
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${deletableVol.id}`,
            orgCoordAgentCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/opportunity/${deletableOpp.id}`,
            orgCoordAgentCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${deletableVol.id}`,
            orgManagerCookie,
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "DELETE",
            `/opportunity/${deletableOpp.id}`,
            orgManagerCookie,
          )
        ).statusCode,
      ).toBe(200);

      // Internal need4deed staff comments on agents stay hidden from AGENT group members
      const staffNoteRes = await inject("POST", "/comment", adminCookie, {
        text: "Internal staff note on agent",
        entityType: EntityTableName.AGENT,
        entityId: orgAgent1.id,
      });
      expect(staffNoteRes.statusCode).toBe(201);
      const staffNoteId = staffNoteRes.json().data.id;
      const agentCommentsRes = await inject(
        "GET",
        `/comment?entityType=${EntityTableName.AGENT}&entityId=${orgAgent1.id}`,
        orgCoordAgentCookie,
      );
      expect(agentCommentsRes.statusCode).toBe(200);
      expect(
        agentCommentsRes.json().data.map((c: { id: number }) => c.id),
      ).not.toContain(staffNoteId);
      await fastify.db.commentRepository.delete({ id: staffNoteId });

      // Matching inside the group succeeds with MATCHED, and rejects closed opportunities & inactive NGOs
      const matchRes = await inject(
        "POST",
        "/opportunity-volunteer",
        orgCoordAgentCookie,
        {
          opportunityId: groupOpp1.id,
          volunteerId: groupVol1.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        },
      );
      expect(matchRes.statusCode).toBe(201);

      const closedOpp = await createOpportunity("ClosedGroupOpp", orgAgent1.id);
      await fastify.db.opportunityRepository.update(
        { id: closedOpp.id },
        { status: OpportunityStatusType.PAST },
      );
      expect(
        (
          await inject("POST", "/opportunity-volunteer", orgCoordAgentCookie, {
            opportunityId: closedOpp.id,
            volunteerId: groupVol2.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          })
        ).statusCode,
      ).toBe(400);

      await fastify.db.agentRepository.update(
        { id: orgAgent2.id },
        { engagementStatus: AgentEngagementStatusType.INACTIVE },
      );
      expect(
        (
          await inject("POST", "/opportunity-volunteer", orgCoordAgentCookie, {
            opportunityId: groupOpp2.id,
            volunteerId: groupVol2.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          })
        ).statusCode,
      ).toBe(403);
      // Inactive NGO check also applies to feedback & appreciation for group members
      expect(
        (
          await inject(
            "POST",
            `/opportunity/${groupOpp2.id}/feedback`,
            orgCoordAgentCookie,
            { text: "Feedback on inactive NGO" },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${groupVol2.id}/appreciation`,
            orgCoordAgentCookie,
            {
              title: VolunteerStateAppreciationType.T_SHIRT,
              status: AppreciationStatusType.PENDING,
              dateDue: "2026-12-24T00:00:00.000Z",
            },
          )
        ).statusCode,
      ).toBe(403);
      await fastify.db.agentRepository.update(
        { id: orgAgent2.id },
        { engagementStatus: AgentEngagementStatusType.ACTIVE },
      );

      // Appreciation for a group volunteer rejects an outside NGO's opportunityId
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${groupVol1.id}/appreciation`,
            orgCoordAgentCookie,
            {
              title: VolunteerStateAppreciationType.T_SHIRT,
              status: AppreciationStatusType.PENDING,
              dateDue: "2026-12-24T00:00:00.000Z",
              opportunityId: outsideOpp.id,
            },
          )
        ).statusCode,
      ).toBe(404);

      // Existing platform-volunteer match on a group opportunity can still be updated & its log read,
      // but /volunteer/:id/opportunity-linked/:m2mId enforces the same status rules as /opportunity-volunteer/:id
      const pendingPlatformMatch =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            opportunityId: groupOpp2.id,
            volunteerId: platformVol.id,
            status: OpportunityVolunteerStatusType.PENDING,
          }),
        );
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${platformVol.id}/opportunity-linked/${pendingPlatformMatch.id}`,
            orgCoordAgentCookie,
            { status: OpportunityVolunteerStatusType.MATCHED },
          )
        ).statusCode,
      ).toBe(403);
      await fastify.db.opportunityVolunteerRepository.update(
        { id: pendingPlatformMatch.id },
        { status: OpportunityVolunteerStatusType.PAST },
      );
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${platformVol.id}/opportunity-linked/${pendingPlatformMatch.id}`,
            orgCoordAgentCookie,
          )
        ).statusCode,
      ).toBe(403);
      await fastify.db.opportunityVolunteerRepository.delete({
        id: pendingPlatformMatch.id,
      });

      const platformMatch =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            opportunityId: groupOpp1.id,
            volunteerId: platformVol.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          }),
        );
      expect(
        (
          await inject(
            "GET",
            `/opportunity-volunteer/${platformMatch.id}/activity-log`,
            orgCoordAgentCookie,
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "PATCH",
            `/opportunity-volunteer/${platformMatch.id}`,
            orgCoordAgentCookie,
            { status: OpportunityVolunteerStatusType.ACTIVE },
          )
        ).statusCode,
      ).toBe(204);

      // Member active at BOTH a grouped agent and a non-grouped agent keeps access to the non-grouped agent
      const { user: dualAgentUser, person: dualAgentPerson } =
        await createAccount(UserRole.AGENT, "DualAgentMember");
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: orgAgent1.id,
          personId: dualAgentPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: outsideAgent.id,
          personId: dualAgentPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const dualCookie = await login(dualAgentUser);
      expect(
        (await inject("GET", `/opportunity/${outsideOpp.id}`, dualCookie))
          .statusCode,
      ).toBe(200);
      // Cannot create MATCHED match between grouped agent A's opp and independent agent B's volunteer
      expect(
        (
          await inject("POST", "/opportunity-volunteer", dualCookie, {
            opportunityId: groupOpp1.id,
            volunteerId: outsideVol.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          })
        ).statusCode,
      ).toBe(403);
      // Active member of independent agent B can PATCH B's own volunteer, but not platform volunteers or DELETE B's opportunity via group powers
      expect(
        (
          await inject("PATCH", `/volunteer/${outsideVol.id}`, dualCookie, {
            infoAbout: "Updated by own independent NGO member",
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject("PATCH", `/volunteer/${platformVol.id}`, dualCookie, {
            infoAbout: "Should not edit platform volunteer",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/opportunity/${outsideOpp.id}`, dualCookie))
          .statusCode,
      ).toBe(403);
      // Cannot move a group opportunity out to independent agent B
      expect(
        (
          await inject("PATCH", `/opportunity/${groupOpp1.id}`, dualCookie, {
            agent: { id: outsideAgent.id },
          })
        ).statusCode,
      ).toBe(403);

      // need4deed coordinator (not in any group) sees platform volunteers & opportunities,
      // while NGO-owned volunteers remain hidden per be#1457
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${platformVol.id}`,
            n4dCoordinatorCookie,
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${groupVol1.id}`,
            n4dCoordinatorCookie,
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/opportunity/${groupOpp1.id}`,
            n4dCoordinatorCookie,
          )
        ).statusCode,
      ).toBe(200);
    });

    it("limits a single-Einrichtung group coordinator (agent_person) and keeps regular NGO Vorschlag anfragen unchanged", async () => {
      const groupAgent = await createAgent("SingleGroupAgent");
      const otherAgent = await createAgent("RegularNgoAgent");
      const thirdAgent = await createAgent("ThirdNgoAgent");

      const groupRes = await inject("POST", "/group", adminCookie, {
        title: "Single Einrichtung Group",
        agentId: groupAgent.id,
      });
      expect(groupRes.statusCode).toBe(201);
      createdGroupIds.push(groupRes.json().data.id);

      const { volunteer: groupVol } = await createVolunteer(
        "SingleGroupVol",
        groupAgent.id,
      );
      const { volunteer: platformVol } = await createVolunteer(
        "PlatformVolForSingle",
        null,
      );
      const { volunteer: thirdVol } = await createVolunteer(
        "ThirdNgoVol",
        thirdAgent.id,
      );

      const groupOpp = await createOpportunity("SingleGroupOpp", groupAgent.id);
      const otherOpp = await createOpportunity("RegularNgoOpp", otherAgent.id);

      // Coordinator of the single-Einrichtung group via agent_person
      const { user: singleGroupCoord, person: singleGroupCoordPerson } =
        await createAccount(UserRole.AGENT, "SingleCoord");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: groupAgent.id,
          personId: singleGroupCoordPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const singleGroupCookie = await login(singleGroupCoord);

      const volList = await inject(
        "GET",
        "/volunteer?limit=100",
        singleGroupCookie,
      );
      expect(volList.statusCode).toBe(200);
      const volIds = volList.json().data.map((v: { id: number }) => v.id);
      expect(volIds).toContain(groupVol.id);
      expect(volIds).not.toContain(thirdVol.id);

      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${groupVol.id}`,
            singleGroupCookie,
            {
              infoAbout: "Edited by single-agent group coordinator",
            },
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (await inject("GET", `/opportunity/${groupOpp.id}`, singleGroupCookie))
          .statusCode,
      ).toBe(200);
      expect(
        (await inject("GET", `/opportunity/${otherOpp.id}`, singleGroupCookie))
          .statusCode,
      ).toBe(404);

      // GET /opportunity/other works for group members and excludes own group's opportunities
      const otherOppsForGroup = await inject(
        "GET",
        "/opportunity/other?limit=100",
        singleGroupCookie,
      );
      expect(otherOppsForGroup.statusCode).toBe(200);
      const otherOppIds = otherOppsForGroup
        .json()
        .data.map((o: { id: number }) => o.id);
      expect(otherOppIds).toContain(otherOpp.id);
      expect(otherOppIds).not.toContain(groupOpp.id);

      // Regular non-group NGO member & group member keep suggestion-request and live-sharing PENDING flow unchanged
      const { user: regularNgo, person: regularNgoPerson } =
        await createAccount(UserRole.AGENT, "RegularNgo");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: otherAgent.id,
          personId: regularNgoPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const { person: thirdNgoMember } = await createAccount(
        UserRole.AGENT,
        "ThirdNgoMember",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: thirdAgent.id,
          personId: thirdNgoMember.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      await fastify.db.agentRepository.update(
        { id: In([groupAgent.id, otherAgent.id, thirdAgent.id]) },
        { sharesVolunteers: true },
      );

      // Group member can request a suggestion for a sharing-peer volunteer
      const groupSuggestionRes = await inject(
        "POST",
        `/volunteer/${thirdVol.id}/suggestion-request`,
        singleGroupCookie,
        { opportunityId: groupOpp.id },
      );
      expect(groupSuggestionRes.statusCode).toBe(201);

      // Group member can create a live-sharing PENDING match (but not MATCHED) to a sharing-peer opportunity
      expect(
        (
          await inject("POST", "/opportunity-volunteer", singleGroupCookie, {
            opportunityId: otherOpp.id,
            volunteerId: groupVol.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("POST", "/opportunity-volunteer", singleGroupCookie, {
            opportunityId: otherOpp.id,
            volunteerId: groupVol.id,
            status: OpportunityVolunteerStatusType.PENDING,
          })
        ).statusCode,
      ).toBe(201);

      const regularNgoCookie = await login(regularNgo);
      const suggestionRes = await inject(
        "POST",
        `/volunteer/${thirdVol.id}/suggestion-request`,
        regularNgoCookie,
        { opportunityId: otherOpp.id },
      );
      expect(suggestionRes.statusCode).toBe(201);
      // Regular NGO still sees platform volunteer (masked)
      expect(
        (await inject("GET", `/volunteer/${platformVol.id}`, regularNgoCookie))
          .statusCode,
      ).toBe(200);
      // Clean up suggestion-request comments
      await fastify.db.commentRepository.delete({
        entityId: thirdVol.id,
      } as Partial<Comment>);
    });
  });

  describe("DELETE /group/:id hand-back and PII erasure", () => {
    it("hands volunteers, opportunities, and users back to need4deed and erases group people's PII", async () => {
      const org = await createOrg("DeleteTräger");
      const orgAgent = await createAgent("DeleteTrägerAgent", org.id);
      const bystanderAgent = await createAgent("BystanderAgent");

      const {
        volunteer: groupVol,
        person: groupVolPerson,
        user: groupVolUser,
      } = await createVolunteer("GroupVolToErase", orgAgent.id, true);
      const { volunteer: bystanderVol, person: bystanderPerson } =
        await createVolunteer("BystanderVol", bystanderAgent.id);

      const groupOpp = await createOpportunity(
        "GroupOppToHandBack",
        orgAgent.id,
      );
      const bystanderOpp = await createOpportunity(
        "BystanderOpp",
        bystanderAgent.id,
      );

      const { user: groupCoordUser, person: groupCoordPerson } =
        await createAccount(UserRole.AGENT, "GroupCoordToErase");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent.id,
          personId: groupCoordPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      // Protected people: a need4deed coordinator, a member of another NGO, and
      // a volunteer who also has a need4deed platform volunteer profile must NOT be erased.
      const { user: n4dCoordMember, person: n4dCoordMemberPerson } =
        await createAccount(UserRole.COORDINATOR, "ProtectedCoord");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent.id,
          personId: n4dCoordMemberPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      const { user: multiNgoMember, person: multiNgoMemberPerson } =
        await createAccount(UserRole.AGENT, "ProtectedMultiNgo");
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: orgAgent.id,
          personId: multiNgoMemberPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: bystanderAgent.id,
          personId: multiNgoMemberPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);

      // A group member who is also a platform volunteer must NOT be erased
      const { person: dualVolPerson } = await createVolunteer(
        "ProtectedDualVol",
        null,
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: orgAgent.id,
          personId: dualVolPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      const createRes = await inject("POST", "/group", adminCookie, {
        title: "Group To Delete",
        organizationId: org.id,
      });
      expect(createRes.statusCode).toBe(201);
      const groupId = createRes.json().data.id;
      createdGroupIds.push(groupId);

      const infoSpy = vi.spyOn(logger, "info");
      const deleteRes = await inject(
        "DELETE",
        `/group/${groupId}`,
        adminCookie,
      );
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.json().data).toEqual({
        id: groupId,
        counts: { volunteers: 1, opportunities: 1, accounts: 3 },
        erasedPersons: 1,
      });
      expect(
        infoSpy.mock.calls.some(
          ([msg]) =>
            typeof msg === "string" && msg.includes(`deleted group ${groupId}`),
        ),
      ).toBe(true);
      infoSpy.mockRestore();

      // Group row removed
      expect(
        await fastify.db.volunteerGroupRepository.findOneBy({ id: groupId }),
      ).toBeNull();
      expect(
        (await inject("GET", `/group/${groupId}`, adminCookie)).statusCode,
      ).toBe(404);

      // Volunteer handed back to need4deed (ownerAgentId = null), row preserved
      const reloadedVol = await fastify.db.volunteerRepository.findOneByOrFail({
        id: groupVol.id,
      });
      expect(reloadedVol.ownerAgentId).toBeNull();

      // Opportunity handed back to need4deed orphanage agent, row preserved
      const reloadedOpp =
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: groupOpp.id,
        });
      expect(reloadedOpp.agentId).toBe(orphanageAgent.id);
      expect(reloadedOpp.contactPersonId).toBeNull();

      // Org group's agents' agent_person memberships detached
      expect(
        await fastify.db.agentPersonRepository.countBy({
          agentId: orgAgent.id,
        }),
      ).toBe(0);

      // Group-only coordinator person had PII erased and login deactivated
      const erasedCoordPerson =
        await fastify.db.personRepository.findOneByOrFail({
          id: groupCoordPerson.id,
        });
      expect(erasedCoordPerson.firstName).toBe("[deleted]");
      expect(erasedCoordPerson.lastName).toBeNull();
      expect(erasedCoordPerson.email).toBeNull();
      expect(erasedCoordPerson.phone).toBeNull();
      expect(erasedCoordPerson.addressId).toBeNull();

      const erasedCoordUser = await fastify.db.userRepository.findOneByOrFail({
        id: groupCoordUser.id,
      });
      expect(erasedCoordUser.isActive).toBe(false);
      expect(erasedCoordUser.deactivatedAt).not.toBeNull();
      expect(erasedCoordUser.email).toBe(erasedEmailFor(groupCoordUser.id));

      // Handed-back volunteer keeps their person row and login intact
      const keptVolPerson = await fastify.db.personRepository.findOneByOrFail({
        id: groupVolPerson.id,
      });
      expect(keptVolPerson.firstName).toBe("GroupVolToErase");
      expect(keptVolPerson.email).not.toBeNull();
      const keptVolUser = await fastify.db.userRepository.findOneByOrFail({
        id: groupVolUser!.id,
      });
      expect(keptVolUser.isActive).toBe(true);
      expect(keptVolUser.email).not.toBe(erasedEmailFor(groupVolUser!.id));

      // Protected people (need4deed coordinator, multi-NGO member, existing need4deed volunteer) were NOT erased
      for (const [personId, expectedFirst] of [
        [n4dCoordMemberPerson.id, "ProtectedCoord"],
        [multiNgoMemberPerson.id, "ProtectedMultiNgo"],
        [dualVolPerson.id, "ProtectedDualVol"],
      ] as const) {
        const keptPerson = await fastify.db.personRepository.findOneByOrFail({
          id: personId,
        });
        expect(keptPerson.firstName).toBe(expectedFirst);
        expect(keptPerson.email).not.toBeNull();
      }
      for (const userId of [n4dCoordMember.id, multiNgoMember.id]) {
        const keptUser = await fastify.db.userRepository.findOneByOrFail({
          id: userId,
        });
        expect(keptUser.isActive).toBe(true);
      }

      // Bystanders untouched
      const reloadedBystanderVol =
        await fastify.db.volunteerRepository.findOneByOrFail({
          id: bystanderVol.id,
        });
      expect(reloadedBystanderVol.ownerAgentId).toBe(bystanderAgent.id);
      const reloadedBystanderPerson =
        await fastify.db.personRepository.findOneByOrFail({
          id: bystanderPerson.id,
        });
      expect(reloadedBystanderPerson.firstName).toBe("BystanderVol");
      const reloadedBystanderOpp =
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: bystanderOpp.id,
        });
      expect(reloadedBystanderOpp.agentId).toBe(bystanderAgent.id);
    });

    it("deletes a single-Einrichtung group, detaching agent_person and erasing its people", async () => {
      const soloAgent = await createAgent("DeleteSoloAgent");
      const { volunteer: soloVol, person: soloVolPerson } =
        await createVolunteer("SoloVolToErase", soloAgent.id);
      const soloOpp = await createOpportunity("SoloOpp", soloAgent.id);
      const { user: soloCoord, person: soloCoordPerson } = await createAccount(
        UserRole.AGENT,
        "SoloCoord",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: soloAgent.id,
          personId: soloCoordPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      const createRes = await inject("POST", "/group", adminCookie, {
        title: "Solo Group To Delete",
        agentId: soloAgent.id,
      });
      expect(createRes.statusCode).toBe(201);
      const groupId = createRes.json().data.id;
      createdGroupIds.push(groupId);

      const deleteRes = await inject(
        "DELETE",
        `/group/${groupId}`,
        adminCookie,
      );
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.json().data).toEqual({
        id: groupId,
        counts: { volunteers: 1, opportunities: 1, accounts: 1 },
        erasedPersons: 1,
      });

      expect(
        (
          await fastify.db.volunteerRepository.findOneByOrFail({
            id: soloVol.id,
          })
        ).ownerAgentId,
      ).toBeNull();
      expect(
        (
          await fastify.db.opportunityRepository.findOneByOrFail({
            id: soloOpp.id,
          })
        ).agentId,
      ).toBe(orphanageAgent.id);
      expect(
        await fastify.db.agentPersonRepository.countBy({
          agentId: soloAgent.id,
        }),
      ).toBe(0);
      // Handed-back volunteer keeps their person row; group member person is erased
      expect(
        (
          await fastify.db.personRepository.findOneByOrFail({
            id: soloVolPerson.id,
          })
        ).firstName,
      ).toBe("SoloVolToErase");
      expect(
        (
          await fastify.db.personRepository.findOneByOrFail({
            id: soloCoordPerson.id,
          })
        ).firstName,
      ).toBe("[deleted]");
      expect(
        (
          await fastify.db.userRepository.findOneByOrFail({
            id: soloCoord.id,
          })
        ).email,
      ).toBe(erasedEmailFor(soloCoord.id));
    });
  });

  describe("group security guards and multi-group edge cases", () => {
    it("restricts organizationId, statusEngagement, and trustLevel on PATCH /agent/:id to staff and prevents group overlap", async () => {
      const groupedOrg = await createOrg("PatchGuardOrg");
      const groupRes = await inject("POST", "/group", adminCookie, {
        title: "Patch Guard Org Group",
        organizationId: groupedOrg.id,
      });
      expect(groupRes.statusCode).toBe(201);
      createdGroupIds.push(groupRes.json().data.id);

      const ungroupedAgent = await createAgent("UngroupedPatchAgent");
      const { user: memberUser, person: memberPerson } = await createAccount(
        UserRole.AGENT,
        "UngroupedPatchMember",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: ungroupedAgent.id,
          personId: memberPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const memberCookie = await login(memberUser);

      expect(
        (
          await inject("PATCH", `/agent/${ungroupedAgent.id}`, memberCookie, {
            organizationId: groupedOrg.id,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/agent/${ungroupedAgent.id}`, memberCookie, {
            statusEngagement: AgentEngagementStatusType.INACTIVE,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/agent/${ungroupedAgent.id}`, memberCookie, {
            trustLevel: AgentTrustType.HIGH,
          })
        ).statusCode,
      ).toBe(403);

      const soloAgent = await createAgent("SoloAgentOverlap");
      const soloGroupRes = await inject("POST", "/group", adminCookie, {
        title: "Solo Overlap Group",
        agentId: soloAgent.id,
      });
      expect(soloGroupRes.statusCode).toBe(201);
      createdGroupIds.push(soloGroupRes.json().data.id);

      expect(
        (
          await inject("PATCH", `/agent/${soloAgent.id}`, adminCookie, {
            organizationId: groupedOrg.id,
          })
        ).statusCode,
      ).toBe(409);
    });

    it("blocks non-managers from adding manager contacts or changing a manager contact's email", async () => {
      const agent = await createAgent("ContactRoleGuardAgent");
      const { user: coordUser, person: coordPerson } = await createAccount(
        UserRole.AGENT,
        "ContactCoord",
      );
      const { user: mgrUser, person: mgrPerson } = await createAccount(
        UserRole.AGENT,
        "ContactMgr",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: agent.id,
          personId: coordPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const mgrMembership = await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: agent.id,
          personId: mgrPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const coordCookie = await login(coordUser);
      const mgrCookie = await login(mgrUser);

      expect(
        (
          await inject("POST", `/agent/${agent.id}/contact`, coordCookie, {
            firstName: "Fake",
            lastName: "Manager",
            email: `fake-mgr-${randomNumericSuffix()}@group-test.need4deed.org`,
            role: AgentRoleType.MANAGER,
          })
        ).statusCode,
      ).toBe(403);

      const addByMgr = await inject(
        "POST",
        `/agent/${agent.id}/contact`,
        mgrCookie,
        {
          firstName: "Real",
          lastName: "Manager",
          email: `real-mgr-${randomNumericSuffix()}@group-test.need4deed.org`,
          role: AgentRoleType.MANAGER,
        },
      );
      expect(addByMgr.statusCode).toBe(201);
      createdPersonIds.push(addByMgr.json().data.person.id);

      expect(
        (
          await inject(
            "PATCH",
            `/agent/${agent.id}/contact/${mgrMembership.id}`,
            coordCookie,
            {
              email: `hijack-${randomNumericSuffix()}@group-test.need4deed.org`,
            },
          )
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await inject(
            "PATCH",
            `/agent/${agent.id}/contact/${mgrMembership.id}`,
            mgrCookie,
            {
              email: `updated-mgr-${randomNumericSuffix()}@group-test.need4deed.org`,
            },
          )
        ).statusCode,
      ).toBe(200);
    });

    it("keeps own and group agents separate in suggestion requests and appreciation fallback", async () => {
      const org = await createOrg("DualAccessOrg");
      const groupAgent1 = await createAgent("DualGroupA1", org.id);
      const groupAgent2 = await createAgent("DualGroupA2", org.id);
      const directAgent = await createAgent("DualDirectA");
      const groupRes = await inject("POST", "/group", adminCookie, {
        title: "Dual Access Org Group",
        organizationId: org.id,
      });
      expect(groupRes.statusCode).toBe(201);
      createdGroupIds.push(groupRes.json().data.id);

      const { user: dualUser, person: dualPerson } = await createAccount(
        UserRole.AGENT,
        "DualSuggestMember",
      );
      const { person: groupAgent2Member } = await createAccount(
        UserRole.AGENT,
        "DualGroupA2Member",
      );
      const { person: directAgentMember } = await createAccount(
        UserRole.AGENT,
        "DualDirectOther",
      );
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: groupAgent1.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: directAgent.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: groupAgent2.id,
          personId: groupAgent2Member.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: directAgent.id,
          personId: directAgentMember.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const dualCookie = await login(dualUser);

      const { volunteer: groupVol2 } = await createVolunteer(
        "DualGroupVol2",
        groupAgent2.id,
      );
      const { volunteer: directVol } = await createVolunteer(
        "DualDirectVol",
        directAgent.id,
      );
      const groupOpp2 = await createOpportunity(
        "DualGroupOpp2",
        groupAgent2.id,
      );
      const directOpp = await createOpportunity(
        "DualDirectOpp",
        directAgent.id,
      );

      expect(
        (
          await inject(
            "POST",
            `/volunteer/${groupVol2.id}/suggestion-request`,
            dualCookie,
            { opportunityId: directOpp.id },
          )
        ).statusCode,
      ).toBe(201);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${directVol.id}/suggestion-request`,
            dualCookie,
            { opportunityId: groupOpp2.id },
          )
        ).statusCode,
      ).toBe(201);

      await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          opportunityId: directOpp.id,
          volunteerId: groupVol2.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );
      const appreciationRes = await inject(
        "POST",
        `/volunteer/${groupVol2.id}/appreciation`,
        dualCookie,
        {
          title: VolunteerStateAppreciationType.T_SHIRT,
          status: AppreciationStatusType.PENDING,
          dateDue: "2026-12-24T00:00:00.000Z",
          opportunityId: directOpp.id,
        },
      );
      expect(appreciationRes.statusCode).toBe(201);
      await fastify.db.appreciationRepository.delete({
        id: appreciationRes.json().data.id,
      });
    });

    it("serializes concurrent group creation and domain auto-link under READ COMMITTED and keeps joins into grouped agents PENDING", async () => {
      const raceDomain = `race-group-${randomNumericSuffix()}.de`;
      const raceOrg = await fastify.db.organizationRepository.save(
        new Organization({
          title: `RaceOrg-${randomNumericSuffix()}`,
          website: `https://${raceDomain}`,
        }),
      );
      createdOrgIds.push(raceOrg.id);

      const candidateAgent = await createAgent("RaceCandidateAgent");
      const candidatePerson = await createPerson("RaceCandidateMember");
      const candidateUser = await fastify.db.userRepository.save(
        new User({
          email: `staff-${randomNumericSuffix()}@${raceDomain}`,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: candidatePerson.id,
        }),
      );
      createdUserIds.push(candidateUser.id);
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: candidateAgent.id,
          personId: candidatePerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );

      let releaseGroupTx!: () => void;
      const groupInserted = new Promise<void>((resolve) => {
        const txPromise = fastify.db.agentRepository.manager.transaction(
          async (manager) => {
            const created = await createVolunteerGroup(manager, {
              title: "Concurrent Race Group",
              organizationId: raceOrg.id,
            });
            createdGroupIds.push(created.id);
            resolve();
            await new Promise<void>((r) => {
              releaseGroupTx = r;
            });
          },
        );
        void txPromise;
      });

      await groupInserted;
      const linkPromise = linkAgentToDomainOrganization(
        fastify.db.agentRepository.manager,
        candidateAgent.id,
      );
      await new Promise((r) => setTimeout(r, 100));
      releaseGroupTx();
      expect(await linkPromise).toBe(false);
      expect(
        (
          await fastify.db.agentRepository.findOneByOrFail({
            id: candidateAgent.id,
          })
        ).organizationId,
      ).toBeNull();

      const groupedExistingAgent = await createAgent(
        "GroupedJoinTarget",
        raceOrg.id,
      );
      const existingMemberPerson = await createPerson("GroupedExistingMember");
      const existingDomain = `grouped-join-${randomNumericSuffix()}.de`;
      await fastify.db.personRepository.update(
        { id: existingMemberPerson.id },
        { email: `lead@${existingDomain}` },
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: groupedExistingAgent.id,
          personId: existingMemberPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const joinerPerson = await createPerson("GroupedJoiner");
      const joinResult = await joinAgent(
        joinerPerson.id,
        groupedExistingAgent.id,
        `newcomer@${existingDomain}`,
      );
      expect(joinResult.membershipStatus).toBe(AgentMembershipStatus.PENDING);
    });

    it("enforces inactive NGO checks on group volunteer PATCH/DELETE, opportunity DELETE, and same-group match PATCH", async () => {
      const org = await createOrg("InactiveCheckOrg");
      const activeAgent = await createAgent("InactiveCheckActive", org.id);
      const inactiveAgent = await createAgent("InactiveCheckTarget", org.id);
      const groupRes = await inject("POST", "/group", adminCookie, {
        title: "Inactive Check Group",
        organizationId: org.id,
      });
      expect(groupRes.statusCode).toBe(201);
      createdGroupIds.push(groupRes.json().data.id);

      const { user: mgrUser, person: mgrPerson } = await createAccount(
        UserRole.AGENT,
        "InactiveCheckMgr",
      );
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: activeAgent.id,
          personId: mgrPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const mgrCookie = await login(mgrUser);

      const { volunteer: targetVol } = await createVolunteer(
        "InactiveTargetVol",
        inactiveAgent.id,
      );
      const activeOpp = await createOpportunity(
        "InactiveActiveOpp",
        activeAgent.id,
      );
      const targetOpp = await createOpportunity(
        "InactiveTargetOpp",
        inactiveAgent.id,
      );
      const match = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          opportunityId: activeOpp.id,
          volunteerId: targetVol.id,
          status: OpportunityVolunteerStatusType.PENDING,
        }),
      );

      await fastify.db.agentRepository.update(
        { id: inactiveAgent.id },
        { engagementStatus: AgentEngagementStatusType.INACTIVE },
      );

      expect(
        (
          await inject("PATCH", `/volunteer/${targetVol.id}`, mgrCookie, {
            infoAbout: "Blocked on inactive NGO",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/volunteer/${targetVol.id}`, mgrCookie))
          .statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/opportunity/${targetOpp.id}`, mgrCookie))
          .statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "PATCH",
            `/opportunity-volunteer/${match.id}`,
            mgrCookie,
            {
              status: OpportunityVolunteerStatusType.MATCHED,
            },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${targetVol.id}/opportunity-linked/${match.id}`,
            mgrCookie,
            { status: OpportunityVolunteerStatusType.MATCHED },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${targetVol.id}/opportunity-linked/${match.id}`,
            mgrCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/opportunity/${targetOpp.id}`, mgrCookie, {
            agent: { id: activeAgent.id },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/opportunity/${activeOpp.id}`, mgrCookie, {
            agent: { id: inactiveAgent.id },
          })
        ).statusCode,
      ).toBe(403);

      const { user: inactiveOnlyUser, person: inactiveOnlyPerson } =
        await createAccount(UserRole.AGENT, "InactiveOnlyMgr");
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: inactiveAgent.id,
          personId: inactiveOnlyPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const inactiveOnlyCookie = await login(inactiveOnlyUser);
      expect(
        (
          await inject(
            "GET",
            `/opportunity/${activeOpp.id}`,
            inactiveOnlyCookie,
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "DELETE",
            `/opportunity/${activeOpp.id}`,
            inactiveOnlyCookie,
          )
        ).statusCode,
      ).toBe(403);

      await fastify.db.agentRepository.update(
        { id: inactiveAgent.id },
        { engagementStatus: AgentEngagementStatusType.ACTIVE },
      );
    });

    it("scopes volunteer recommended opportunities to the volunteer's own group when caller is in multiple groups", async () => {
      const agentG1 = await createAgent("MultiGroupG1Agent");
      const agentG2 = await createAgent("MultiGroupG2Agent");
      const g1Res = await inject("POST", "/group", adminCookie, {
        title: "Multi Group G1",
        agentId: agentG1.id,
      });
      const g2Res = await inject("POST", "/group", adminCookie, {
        title: "Multi Group G2",
        agentId: agentG2.id,
      });
      expect(g1Res.statusCode).toBe(201);
      expect(g2Res.statusCode).toBe(201);
      createdGroupIds.push(g1Res.json().data.id, g2Res.json().data.id);

      const { user: multiUser, person: multiPerson } = await createAccount(
        UserRole.AGENT,
        "MultiGroupCoord",
      );
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: agentG1.id,
          personId: multiPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: agentG2.id,
          personId: multiPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const multiCookie = await login(multiUser);

      const { volunteer: volG1 } = await createVolunteer(
        "MultiGroupVolG1",
        agentG1.id,
      );
      await fastify.db.volunteerRepository.update(
        { id: volG1.id },
        { statusTypes: [OpportunityType.REGULAR] },
      );
      const oppG1 = await createOpportunity("MultiGroupOppG1", agentG1.id);
      const oppG2 = await createOpportunity("MultiGroupOppG2", agentG2.id);

      const recRes = await inject(
        "GET",
        `/volunteer/${volG1.id}/recommended-opportunities?limit=10`,
        multiCookie,
      );
      expect(recRes.statusCode).toBe(200);
      const recIds = recRes
        .json()
        .data.map((o: { id: number | string }) => Number(o.id));
      expect(recIds).toContain(oppG1.id);
      expect(recIds).not.toContain(oppG2.id);
    });
  });
});
