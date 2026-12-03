import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OrganizationPerson from "../../../data/entity/m2m/organization-person";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import Post from "../../../data/entity/post.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { resolveNeed4deedAgentId } from "../../../server/utils/data/need4deed-agent";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";
const MASKED = /^[a-z]\*\*\*$/;

describe("Träger members, /me organizationMemberships, and scoped read access", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let adminCookie: string;
  let coordinatorCookie: string;
  let volunteerCookie: string;
  let traegerCookie: string;
  let emptyTraegerCookie: string;
  let multiLocalityCookie: string;
  let memberTargetCookie: string;

  let orgMain: Organization;
  let orgEmpty: Organization;
  let orgOther: Organization;

  let agentA1: Agent;
  let agentA2: Agent;
  let agentUnclaimed: Agent;
  let agentOther: Agent;
  let need4deedAgentId: number | null;

  let oppA1: Opportunity;
  let oppA1Accompanying: Opportunity;
  let oppA2: Opportunity;
  let oppUnclaimed: Opportunity;
  let oppOther: Opportunity;
  let oppPool: Opportunity | null = null;

  let volA1: Volunteer;
  let volA2: Volunteer;
  let volOther: Volunteer;
  let volPoolNull: Volunteer;
  let volPoolPlatform: Volunteer | null = null;

  let traegerPerson: Person;
  let emptyTraegerPerson: Person;
  let multiLocalityPerson: Person;
  let memberTargetPerson: Person;
  let memberTargetUser: User;
  let inactiveAgentUser: User;
  let coordinatorUser: User;
  let postFromOther: Post;

  const createdUserIds: number[] = [];
  const createdPersonIds: number[] = [];
  const createdVolunteerIds: number[] = [];
  const createdOpportunityIds: number[] = [];
  const createdAccompanyingIds: number[] = [];
  const createdDealIds: number[] = [];
  const createdAddressIds: number[] = [];
  const createdAgentIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPostIds: number[] = [];

  function signAccess(user: User): string {
    return fastify.jwt.sign({
      id: user.id,
      email: user.email,
      role: user.role,
      type: "access",
    });
  }

  async function makeUser(
    label: string,
    role: UserRole,
    opts: { isActive?: boolean; person?: Person } = {},
  ): Promise<{ user: User; person: Person; cookie: string }> {
    const email = `${label}-${suffix}@traeger-test.example`;
    const person =
      opts.person ??
      (await fastify.db.personRepository.save(
        new Person({
          firstName: `First${label}`,
          lastName: `Last${label}`,
          email,
          phone: "+49 30 5550001",
        }),
      ));
    if (!opts.person) {
      createdPersonIds.push(person.id);
    }
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: opts.isActive ?? true,
        personId: person.id,
      }),
    );
    createdUserIds.push(user.id);
    return { user, person, cookie: signAccess(user) };
  }

  async function makeVolunteer(
    label: string,
    ownerAgentId: number | null,
    postcodeId: number,
  ): Promise<Volunteer> {
    const address = await dataSource.getRepository(Address).save(
      new Address({
        street: `VolStreet ${label} ${suffix}`,
        city: "Berlin",
        postcodeId,
      }),
    );
    createdAddressIds.push(address.id);
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: `VolFirst${label}`,
        lastName: `VolLast${label}`,
        email: `vol-${label}-${suffix}@traeger-test.example`,
        phone: "+49 30 7771234",
        addressId: address.id,
      }),
    );
    createdPersonIds.push(person.id);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId }),
    );
    createdDealIds.push(deal.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({
        personId: person.id,
        dealId: deal.id,
        ownerAgentId,
      }),
    );
    createdVolunteerIds.push(volunteer.id);
    return volunteer;
  }

  async function makeOpportunity(
    label: string,
    agentId: number,
    postcodeId: number,
    opts: {
      contactPersonId?: number;
      accompanying?: boolean;
    } = {},
  ): Promise<Opportunity> {
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId }),
    );
    createdDealIds.push(deal.id);
    const address = await dataSource.getRepository(Address).save(
      new Address({
        street: `OppStreet ${label} ${suffix}`,
        city: "Berlin",
        postcodeId,
      }),
    );
    createdAddressIds.push(address.id);

    let accompanyingId: number | undefined;
    if (opts.accompanying) {
      const acc = await fastify.db.accompanyingRepository.save(
        new Accompanying({
          name: `SecretAccompanied ${label}`,
          address: `SecretAccAddress ${label}`,
          phone: "+49 30 9998888",
          email: `acc-${label}-${suffix}@traeger-test.example`,
          postcodeId,
        }),
      );
      createdAccompanyingIds.push(acc.id);
      accompanyingId = acc.id;
    }

    const opp = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Opp ${label} ${suffix}`,
        type: opts.accompanying
          ? OpportunityType.ACCOMPANYING
          : OpportunityType.REGULAR,
        status: OpportunityStatusType.SEARCHING,
        info: `Public info ${label}`,
        infoConfidential: opts.accompanying
          ? `Confidential notes ${label}`
          : undefined,
        agentId,
        dealId: deal.id,
        addressId: address.id,
        contactPersonId: opts.contactPersonId,
        accompanyingId,
      }),
    );
    createdOpportunityIds.push(opp.id);
    return opp;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    need4deedAgentId = await resolveNeed4deedAgentId(dataSource.manager);

    const [org1, org2, org3] = await fastify.db.organizationRepository.save([
      new Organization({ title: `Main Träger ${suffix}` }),
      new Organization({ title: `Empty Träger ${suffix}` }),
      new Organization({ title: `Other Träger ${suffix}` }),
    ]);
    orgMain = org1;
    orgEmpty = org2;
    orgOther = org3;
    createdOrgIds.push(orgMain.id, orgEmpty.id, orgOther.id);

    const [a1, a2, aUnclaimed, aOther] = await fastify.db.agentRepository.save([
      new Agent({ title: `NGO A1 ${suffix}`, organizationId: orgMain.id }),
      new Agent({ title: `NGO A2 ${suffix}`, organizationId: orgMain.id }),
      new Agent({
        title: `NGO Unclaimed ${suffix}`,
        organizationId: orgMain.id,
        unclaimed: true,
      }),
      new Agent({ title: `NGO Other ${suffix}`, organizationId: orgOther.id }),
    ]);
    agentA1 = a1;
    agentA2 = a2;
    agentUnclaimed = aUnclaimed;
    agentOther = aOther;
    createdAgentIds.push(
      agentA1.id,
      agentA2.id,
      agentUnclaimed.id,
      agentOther.id,
    );

    const admin = await makeUser("admin", UserRole.ADMIN);
    adminCookie = admin.cookie;
    const coord = await makeUser("coord", UserRole.COORDINATOR);
    coordinatorCookie = coord.cookie;
    coordinatorUser = coord.user;
    const volUser = await makeUser("voluser", UserRole.VOLUNTEER);
    volunteerCookie = volUser.cookie;

    const traeger = await makeUser("traeger", UserRole.AGENT);
    traegerPerson = traeger.person;
    traegerCookie = traeger.cookie;

    const emptyTraeger = await makeUser("empty-traeger", UserRole.AGENT);
    emptyTraegerPerson = emptyTraeger.person;
    emptyTraegerCookie = emptyTraeger.cookie;

    const multi = await makeUser("multi-loc", UserRole.AGENT);
    multiLocalityPerson = multi.person;
    multiLocalityCookie = multi.cookie;

    const target = await makeUser("member-target", UserRole.AGENT);
    memberTargetPerson = target.person;
    memberTargetUser = target.user;
    memberTargetCookie = target.cookie;

    const inactive = await makeUser("inactive-agent", UserRole.AGENT, {
      isActive: false,
    });
    inactiveAgentUser = inactive.user;

    await fastify.db.organizationPersonRepository.save([
      new OrganizationPerson({
        organizationId: orgMain.id,
        personId: traegerPerson.id,
        role: AgentRoleType.MANAGER,
        status: AgentMembershipStatus.ACTIVE,
      }),
      new OrganizationPerson({
        organizationId: orgOther.id,
        personId: traegerPerson.id,
        role: AgentRoleType.OTHER,
        status: AgentMembershipStatus.PENDING,
      }),
      new OrganizationPerson({
        organizationId: orgEmpty.id,
        personId: emptyTraegerPerson.id,
        role: AgentRoleType.MANAGER,
        status: AgentMembershipStatus.ACTIVE,
      }),
    ]);

    await fastify.db.agentPersonRepository.save([
      new AgentPerson({
        agentId: agentA1.id,
        personId: multiLocalityPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
      new AgentPerson({
        agentId: agentA2.id,
        personId: multiLocalityPerson.id,
        role: AgentRoleType.SOCIAL_WORKER,
        status: AgentMembershipStatus.ACTIVE,
      }),
    ]);

    const contactPersonA1 = await fastify.db.personRepository.save(
      new Person({
        firstName: "SecretContactFirst",
        lastName: "SecretContactLast",
        email: `contact-a1-${suffix}@traeger-test.example`,
        phone: "+49 30 1112223",
      }),
    );
    createdPersonIds.push(contactPersonA1.id);

    oppA1 = await makeOpportunity("A1", agentA1.id, postcode.id, {
      contactPersonId: contactPersonA1.id,
    });
    oppA1Accompanying = await makeOpportunity(
      "A1Acc",
      agentA1.id,
      postcode.id,
      {
        contactPersonId: contactPersonA1.id,
        accompanying: true,
      },
    );
    oppA2 = await makeOpportunity("A2", agentA2.id, postcode.id);
    oppUnclaimed = await makeOpportunity(
      "Unclaimed",
      agentUnclaimed.id,
      postcode.id,
    );
    oppOther = await makeOpportunity("Other", agentOther.id, postcode.id);
    if (need4deedAgentId) {
      oppPool = await makeOpportunity("Pool", need4deedAgentId, postcode.id);
    }

    volA1 = await makeVolunteer("A1", agentA1.id, postcode.id);
    volA2 = await makeVolunteer("A2", agentA2.id, postcode.id);
    volOther = await makeVolunteer("Other", agentOther.id, postcode.id);
    volPoolNull = await makeVolunteer("PoolNull", null, postcode.id);
    if (need4deedAgentId) {
      volPoolPlatform = await makeVolunteer(
        "PoolPlatform",
        need4deedAgentId,
        postcode.id,
      );
    }

    await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: oppA1.id,
        volunteerId: volA1.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
    );

    postFromOther = await fastify.db.postRepository.save(
      fastify.db.postRepository.create({
        text: `Shared community post ${suffix}`,
        authorId: coord.person.id,
      }),
    );
    createdPostIds.push(postFromOther.id);
  });

  afterAll(async () => {
    if (createdPostIds.length) {
      await fastify.db.postRepository.delete(createdPostIds);
    }
    if (createdOpportunityIds.length) {
      await fastify.db.opportunityVolunteerRepository
        .createQueryBuilder()
        .delete()
        .where("opportunity_id IN (:...ids)", { ids: createdOpportunityIds })
        .execute();
      await fastify.db.opportunityRepository.delete(createdOpportunityIds);
    }
    if (createdAccompanyingIds.length) {
      await fastify.db.accompanyingRepository.delete(createdAccompanyingIds);
    }
    if (createdVolunteerIds.length) {
      await fastify.db.volunteerRepository.delete(createdVolunteerIds);
    }
    if (createdDealIds.length) {
      await fastify.db.dealRepository.delete(createdDealIds);
    }
    if (createdUserIds.length) {
      await fastify.db.userRepository.delete(createdUserIds);
    }
    if (createdOrgIds.length) {
      await fastify.db.organizationPersonRepository
        .createQueryBuilder()
        .delete()
        .where("organization_id IN (:...ids)", { ids: createdOrgIds })
        .execute();
    }
    if (createdAgentIds.length) {
      await fastify.db.agentPersonRepository
        .createQueryBuilder()
        .delete()
        .where("agent_id IN (:...ids)", { ids: createdAgentIds })
        .execute();
      await fastify.db.agentRepository.delete(createdAgentIds);
    }
    if (createdOrgIds.length) {
      await fastify.db.organizationRepository.delete(createdOrgIds);
    }
    if (createdPersonIds.length) {
      await fastify.db.personRepository.delete(createdPersonIds);
    }
    if (createdAddressIds.length) {
      await dataSource.getRepository(Address).delete(createdAddressIds);
    }
    await fastify.close();
  });

  describe("GET /user/me — organizationMemberships", () => {
    it("returns active organizationMemberships and excludes pending ones", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.organizationMemberships).toEqual([
        {
          organizationId: orgMain.id,
          organizationTitle: orgMain.title,
          role: AgentRoleType.MANAGER,
        },
      ]);
      expect(res.json().data.agentMemberships).toEqual([]);
    });

    it("returns empty organizationMemberships for a multi-locality NGO member", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: multiLocalityCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.organizationMemberships).toEqual([]);
      expect(res.json().data.agentMemberships).toHaveLength(2);
    });

    it("omits organizationMemberships for non-AGENT roles", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: coordinatorCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data).not.toHaveProperty("organizationMemberships");
    });
  });

  describe("POST /organization/:id/member and DELETE /organization/:id/member/:personId", () => {
    it("rejects unauthenticated and non-admin callers", async () => {
      const payload = {
        email: memberTargetUser.email,
        role: AgentRoleType.MANAGER,
      };
      expect(
        (
          await fastify.inject({
            method: "POST",
            url: `/organization/${orgMain.id}/member`,
            payload,
          })
        ).statusCode,
      ).toBe(401);

      for (const cookie of [
        coordinatorCookie,
        traegerCookie,
        volunteerCookie,
      ]) {
        expect(
          (
            await fastify.inject({
              method: "POST",
              url: `/organization/${orgMain.id}/member`,
              cookies: { [accessCookieName]: cookie },
              payload,
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await fastify.inject({
              method: "DELETE",
              url: `/organization/${orgMain.id}/member/${traegerPerson.id}`,
              cookies: { [accessCookieName]: cookie },
            })
          ).statusCode,
        ).toBe(403);
      }
    });

    it("404s for unknown organization, unknown email, non-NGO login, or inactive NGO login", async () => {
      const post = (orgId: number, email: string) =>
        fastify.inject({
          method: "POST",
          url: `/organization/${orgId}/member`,
          cookies: { [accessCookieName]: adminCookie },
          payload: { email, role: AgentRoleType.MANAGER },
        });

      expect((await post(999999999, memberTargetUser.email)).statusCode).toBe(
        404,
      );
      expect(
        (await post(orgMain.id, `missing-${suffix}@example.org`)).statusCode,
      ).toBe(404);
      expect((await post(orgMain.id, coordinatorUser.email)).statusCode).toBe(
        404,
      );
      expect((await post(orgMain.id, inactiveAgentUser.email)).statusCode).toBe(
        404,
      );
    });

    it("admin links an existing NGO login by email without sending email, exposes it in /me, and removes it", async () => {
      const notifySpy = vi.spyOn(fastify.notify, "emailAgentAccess");

      const addRes = await fastify.inject({
        method: "POST",
        url: `/organization/${orgMain.id}/member`,
        cookies: { [accessCookieName]: adminCookie },
        payload: {
          email: memberTargetUser.email.toUpperCase(),
          role: AgentRoleType.MANAGER,
        },
      });
      expect(addRes.statusCode).toBe(201);
      expect(addRes.json().data).toEqual({
        organizationId: orgMain.id,
        personId: memberTargetPerson.id,
        role: AgentRoleType.MANAGER,
        status: AgentMembershipStatus.ACTIVE,
      });
      expect(notifySpy).not.toHaveBeenCalled();
      notifySpy.mockRestore();

      const dupRes = await fastify.inject({
        method: "POST",
        url: `/organization/${orgMain.id}/member`,
        cookies: { [accessCookieName]: adminCookie },
        payload: {
          email: memberTargetUser.email,
          role: AgentRoleType.MANAGER,
        },
      });
      expect(dupRes.statusCode).toBe(409);

      const meAfterAdd = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: memberTargetCookie },
      });
      expect(meAfterAdd.json().data.organizationMemberships).toEqual([
        {
          organizationId: orgMain.id,
          organizationTitle: orgMain.title,
          role: AgentRoleType.MANAGER,
        },
      ]);

      const delRes = await fastify.inject({
        method: "DELETE",
        url: `/organization/${orgMain.id}/member/${memberTargetPerson.id}`,
        cookies: { [accessCookieName]: adminCookie },
      });
      expect(delRes.statusCode).toBe(204);

      const delAgain = await fastify.inject({
        method: "DELETE",
        url: `/organization/${orgMain.id}/member/${memberTargetPerson.id}`,
        cookies: { [accessCookieName]: adminCookie },
      });
      expect(delAgain.statusCode).toBe(404);

      const meAfterDel = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: memberTargetCookie },
      });
      expect(meAfterDel.json().data.organizationMemberships).toEqual([]);
    });
  });

  describe("Träger scoped read access — GET /opportunity", () => {
    it("covers only claimed NGOs linked to their Träger, respects filter[agent], and masks PII", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/opportunity?limit=100",
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(res.statusCode).toBe(200);
      const list = res.json().data as {
        id: number;
        volunteerNames: string[];
        accompanyingDetails?: {
          refugeeName?: string;
          appointmentAddress?: string;
          refugeeNumber?: string;
          appointmentPostcode?: string;
        };
      }[];
      const ids = list.map((o) => o.id);

      expect(ids).toContain(oppA1.id);
      expect(ids).toContain(oppA1Accompanying.id);
      expect(ids).toContain(oppA2.id);
      expect(ids).not.toContain(oppUnclaimed.id);
      expect(ids).not.toContain(oppOther.id);
      if (oppPool) {
        expect(ids).not.toContain(oppPool.id);
      }

      const returnedA1 = list.find((o) => o.id === oppA1.id)!;
      expect(returnedA1.volunteerNames).toHaveLength(1);
      expect(returnedA1.volunteerNames[0]).not.toContain("VolFirstA1");
      expect(returnedA1.volunteerNames[0]).not.toContain("VolLastA1");

      const returnedAcc = list.find((o) => o.id === oppA1Accompanying.id)!;
      expect(returnedAcc.accompanyingDetails?.refugeeName).toMatch(MASKED);
      expect(returnedAcc.accompanyingDetails?.appointmentAddress).toMatch(
        MASKED,
      );
      expect(returnedAcc.accompanyingDetails?.refugeeNumber).toMatch(MASKED);
      expect(
        returnedAcc.accompanyingDetails?.appointmentPostcode,
      ).toBeUndefined();

      const filteredOwn = await fastify.inject({
        method: "GET",
        url: `/opportunity?filter[agent]=${agentA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(filteredOwn.statusCode).toBe(200);
      expect(filteredOwn.json().data.map((o: { id: number }) => o.id)).toEqual(
        expect.arrayContaining([oppA1.id, oppA1Accompanying.id]),
      );
      expect(
        filteredOwn.json().data.map((o: { id: number }) => o.id),
      ).not.toContain(oppA2.id);

      const filteredForeign = await fastify.inject({
        method: "GET",
        url: `/opportunity?filter[agent]=${agentOther.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(filteredForeign.statusCode).toBe(200);
      expect(filteredForeign.json()).toMatchObject({ data: [], count: 0 });
    });

    it("allows GET /opportunity/:id for their Träger's NGOs with PII masked, 404s for others, and keeps writes denied", async () => {
      const ownRes = await fastify.inject({
        method: "GET",
        url: `/opportunity/${oppA1Accompanying.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(ownRes.statusCode).toBe(200);
      const ownData = ownRes.json().data;
      expect(ownData.address).toBeNull();
      expect(ownData.description).toBe("");
      expect(ownData.contact?.name).not.toContain("SecretContact");
      expect(ownData.contact?.email).toMatch(MASKED);
      expect(ownData.contact?.phone).toMatch(MASKED);
      expect(ownData.accompanyingDetails?.refugeeName).toMatch(MASKED);
      expect(ownData.accompanyingDetails?.appointmentAddress).toMatch(MASKED);
      expect(ownData.accompanyingDetails?.refugeeNumber).toMatch(MASKED);

      const otherRes = await fastify.inject({
        method: "GET",
        url: `/opportunity/${oppOther.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(otherRes.statusCode).toBe(404);

      const patchRes = await fastify.inject({
        method: "PATCH",
        url: `/opportunity/${oppA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
        payload: { title: "Should fail" },
      });
      expect(patchRes.statusCode).toBe(403);
    });

    it("returns empty opportunities for a Träger with no linked NGOs", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/opportunity",
        cookies: { [accessCookieName]: emptyTraegerCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ data: [], count: 0 });
    });
  });

  describe("Träger scoped read access — GET /volunteer", () => {
    it("covers only volunteers owned by their Träger's NGOs, never the need4deed pool or other NGOs, with PII masked", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/volunteer?limit=100",
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(res.statusCode).toBe(200);
      const list = res.json().data as {
        id: number;
        name: string;
        person?: { firstName?: string; email?: string; phone?: string };
      }[];
      const ids = list.map((v) => v.id);

      expect(ids).toContain(volA1.id);
      expect(ids).toContain(volA2.id);
      expect(ids).not.toContain(volOther.id);
      expect(ids).not.toContain(volPoolNull.id);
      if (volPoolPlatform) {
        expect(ids).not.toContain(volPoolPlatform.id);
      }

      const returnedA1 = list.find((v) => v.id === volA1.id)!;
      expect(returnedA1.name).not.toContain("VolFirstA1");
      expect(returnedA1.name).not.toContain("VolLastA1");

      const filterA1 = await fastify.inject({
        method: "GET",
        url: `/volunteer?filter[ownerAgent]=${agentA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(filterA1.statusCode).toBe(200);
      expect(filterA1.json().data.map((v: { id: number }) => v.id)).toEqual([
        volA1.id,
      ]);

      for (const ownerFilter of [
        "none",
        String(agentOther.id),
        ...(need4deedAgentId ? [String(need4deedAgentId)] : []),
      ]) {
        const forbidden = await fastify.inject({
          method: "GET",
          url: `/volunteer?filter[ownerAgent]=${ownerFilter}`,
          cookies: { [accessCookieName]: traegerCookie },
        });
        expect(forbidden.statusCode).toBe(200);
        expect(forbidden.json()).toMatchObject({ data: [], count: 0 });
      }
    });

    it("allows GET /volunteer/:id for own Träger's NGO volunteers with PII masked, and 404s for pool and other NGOs", async () => {
      const ownRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(ownRes.statusCode).toBe(200);
      const person = ownRes.json().data.person;
      expect(person.firstName).toMatch(MASKED);
      expect(person.lastName).toMatch(MASKED);
      expect(person.email).toMatch(MASKED);
      expect(person.phone).toMatch(MASKED);

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/volunteer/${volPoolNull.id}`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);

      if (volPoolPlatform) {
        expect(
          (
            await fastify.inject({
              method: "GET",
              url: `/volunteer/${volPoolPlatform.id}`,
              cookies: { [accessCookieName]: traegerCookie },
            })
          ).statusCode,
        ).toBe(404);
      }

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/volunteer/${volOther.id}`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);
    });

    it("never exposes the need4deed pool to a Träger with no linked NGOs", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: "/volunteer?limit=100",
        cookies: { [accessCookieName]: emptyTraegerCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ data: [], count: 0 });
    });
  });

  describe("Multi-locality NGO members and Posts chat remain unchanged", () => {
    it("multi-locality NGO members still see their NGOs unmasked and the need4deed pool masked", async () => {
      const oppRes = await fastify.inject({
        method: "GET",
        url: `/opportunity?filter[agent]=${agentA1.id}`,
        cookies: { [accessCookieName]: multiLocalityCookie },
      });
      expect(oppRes.statusCode).toBe(200);
      const opp = oppRes
        .json()
        .data.find((o: { id: number }) => o.id === oppA1.id);
      expect(opp.volunteerNames).toEqual(["VolFirstA1 VolLastA1"]);

      const volOwnRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volA1.id}`,
        cookies: { [accessCookieName]: multiLocalityCookie },
      });
      expect(volOwnRes.statusCode).toBe(200);
      expect(volOwnRes.json().data.person.firstName).toBe("VolFirstA1");

      const volPoolRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volPoolNull.id}`,
        cookies: { [accessCookieName]: multiLocalityCookie },
      });
      expect(volPoolRes.statusCode).toBe(200);
      expect(volPoolRes.json().data.person.firstName).toMatch(MASKED);
    });

    it("Posts chat remains shared by everyone including Träger users", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: `/post?search=${encodeURIComponent(suffix)}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.map((p: { id: number }) => p.id)).toContain(
        postFromOther.id,
      );
    });
  });
});
