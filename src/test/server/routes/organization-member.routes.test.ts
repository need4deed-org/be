import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  DocumentStatusType,
  EntityTableName,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateCGCType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Comment from "../../../data/entity/comment.entity";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import CommentPerson from "../../../data/entity/m2m/comment-person";
import DealSkill from "../../../data/entity/m2m/deal-skill";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OrganizationPerson from "../../../data/entity/m2m/organization-person";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import Post from "../../../data/entity/post.entity";
import Skill from "../../../data/entity/profile/skill.entity";
import User from "../../../data/entity/user.entity";
import VolunteerGroup from "../../../data/entity/volunteer-group.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { getDistrictCentroids } from "../../../data/utils/get-district";
import { createServer } from "../../../server";
import { resolveNeed4deedAgentId } from "../../../server/utils/data/need4deed-agent";
import { randomNumericSuffix } from "../../random";
import { captureSql, maxToManyJoins } from "../../sql-capture";

const PASSWORD = "test_password";
const MASKED = /^[a-z]\*\*\*$/;

describe("Träger members, /me organizationMemberships, and scoped read access", () => {
  let fastify: FastifyInstance;
  let passwordHash: string;
  const suffix = randomNumericSuffix();

  let adminCookie: string;
  let coordinatorCookie: string;
  let volunteerCookie: string;
  let traegerCookie: string;
  let emptyTraegerCookie: string;
  let plainNgoCookie: string;
  let multiLocalityCookie: string;
  let mixedCookie: string;
  let memberTargetCookie: string;

  let orgMain: Organization;
  let orgEmpty: Organization;
  let orgOther: Organization;

  let agentA1: Agent;
  let agentA2: Agent;
  let agentUnclaimed: Agent;
  let agentInactive: Agent;
  let agentOther: Agent;
  let need4deedAgentId: number | null;
  let mapDistrictId: number;
  let mapPostcode: Postcode;
  let otherDistrictPostcode: Postcode;
  let testSkill: Skill;

  let oppA1: Opportunity;
  let oppA1Accompanying: Opportunity;
  let oppA2: Opportunity;
  let oppUnclaimed: Opportunity;
  let oppInactive: Opportunity;
  let oppOther: Opportunity;
  let oppPool: Opportunity | null = null;
  let ovA1: OpportunityVolunteer;
  let ovOther: OpportunityVolunteer;

  let volA1: Volunteer;
  let volA2: Volunteer;
  let volInactive: Volunteer;
  let volOther: Volunteer;
  let volPoolNull: Volunteer;
  let volPoolPlatform: Volunteer | null = null;

  let traegerPerson: Person;
  let emptyTraegerPerson: Person;
  let multiLocalityPerson: Person;
  let multiLocalityUser: User;
  let plainNgoPerson: Person;
  let mixedPerson: Person;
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
        password: passwordHash,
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
    await dataSource
      .getRepository(DealSkill)
      .save(new DealSkill({ dealId: deal.id, skillId: testSkill.id }));
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({
        personId: person.id,
        dealId: deal.id,
        ownerAgentId,
        statusEngagement: VolunteerStateEngagementType.AVAILABLE,
        statusTypes: [OpportunityType.REGULAR],
        infoAbout: `Private about ${label} ${suffix}`,
        infoExperience: `Private experience ${label} ${suffix}`,
        statusCGC: DocumentStatusType.YES,
        statusVaccination: DocumentStatusType.YES,
        statusCgcProcess: VolunteerStateCGCType.UPLOADED,
        statusCGCDate: new Date("2026-01-10"),
        statusCGCApplicationDate: new Date("2026-01-01"),
        statusVaccinationDate: new Date("2026-02-15"),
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
    passwordHash = await hashPassword(PASSWORD);

    const [geocodedRow]: { postcodeId: number; districtId: number }[] =
      await fastify.db.districtRepository.manager.query(
        `WITH first_dp AS (
           SELECT dp.postcode_id, dp.district_id, p.latitude, p.longitude
             FROM district_postcode dp
             JOIN postcode p ON p.id = dp.postcode_id
            WHERE p.latitude IS NOT NULL
              AND p.longitude IS NOT NULL
              AND dp.id = (
                SELECT MIN(m.id)
                  FROM district_postcode m
                 WHERE m.postcode_id = dp.postcode_id
              )
         ),
         centroids AS (
           SELECT district_id,
                  AVG(latitude) AS avg_lat,
                  AVG(longitude) AS avg_lon
             FROM first_dp
            GROUP BY district_id
         )
         SELECT f.postcode_id AS "postcodeId", f.district_id AS "districtId"
           FROM first_dp f
           JOIN centroids c ON c.district_id = f.district_id
          ORDER BY (ABS(f.latitude - c.avg_lat) + ABS(f.longitude - c.avg_lon)) DESC,
                   f.postcode_id ASC
          LIMIT 1`,
      );
    mapDistrictId = geocodedRow.districtId;
    mapPostcode = await fastify.db.postcodeRepository.findOneByOrFail({
      id: geocodedRow.postcodeId,
    });
    const [otherDistrictRow]: { postcodeId: number }[] =
      await fastify.db.districtRepository.manager.query(
        `SELECT dp.postcode_id AS "postcodeId"
           FROM district_postcode dp
           JOIN postcode p ON p.id = dp.postcode_id
          WHERE dp.district_id <> $1
            AND p.latitude IS NOT NULL
            AND p.longitude IS NOT NULL
          ORDER BY dp.id ASC
          LIMIT 1`,
        [mapDistrictId],
      );
    otherDistrictPostcode = await fastify.db.postcodeRepository.findOneByOrFail(
      {
        id: otherDistrictRow.postcodeId,
      },
    );
    const agentA1Address = await dataSource.getRepository(Address).save(
      new Address({
        street: `AgentA1Street ${suffix}`,
        city: "Berlin",
        postcodeId: otherDistrictPostcode.id,
      }),
    );
    createdAddressIds.push(agentA1Address.id);
    testSkill = await dataSource
      .getRepository(Skill)
      .save(new Skill({ title: `TraegerTestSkill-${suffix}` }));
    const postcode = mapPostcode;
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

    const [a1, a2, aUnclaimed, aInactive, aOther] =
      await fastify.db.agentRepository.save([
        new Agent({
          title: `NGO A1 ${suffix}`,
          organizationId: orgMain.id,
          addressId: agentA1Address.id,
        }),
        new Agent({ title: `NGO A2 ${suffix}`, organizationId: orgMain.id }),
        new Agent({
          title: `NGO Unclaimed ${suffix}`,
          organizationId: orgMain.id,
          unclaimed: true,
        }),
        new Agent({
          title: `NGO Inactive ${suffix}`,
          organizationId: orgMain.id,
          engagementStatus: AgentEngagementStatusType.INACTIVE,
        }),
        new Agent({
          title: `NGO Other ${suffix}`,
          organizationId: orgOther.id,
        }),
      ]);
    agentA1 = a1;
    agentA2 = a2;
    agentUnclaimed = aUnclaimed;
    agentInactive = aInactive;
    agentOther = aOther;
    createdAgentIds.push(
      agentA1.id,
      agentA2.id,
      agentUnclaimed.id,
      agentInactive.id,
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
    multiLocalityUser = multi.user;
    multiLocalityCookie = multi.cookie;

    const plainNgo = await makeUser("plain-ngo", UserRole.AGENT);
    plainNgoPerson = plainNgo.person;
    plainNgoCookie = plainNgo.cookie;

    const mixed = await makeUser("mixed", UserRole.AGENT);
    mixedPerson = mixed.person;
    mixedCookie = mixed.cookie;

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
      new OrganizationPerson({
        organizationId: orgMain.id,
        personId: mixedPerson.id,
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
      new AgentPerson({
        agentId: agentA1.id,
        personId: plainNgoPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
      new AgentPerson({
        agentId: agentA1.id,
        personId: mixedPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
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
    oppInactive = await makeOpportunity(
      "Inactive",
      agentInactive.id,
      postcode.id,
    );
    oppOther = await makeOpportunity("Other", agentOther.id, postcode.id);
    if (need4deedAgentId) {
      oppPool = await makeOpportunity("Pool", need4deedAgentId, postcode.id);
    }

    volA1 = await makeVolunteer("A1", agentA1.id, postcode.id);
    volA2 = await makeVolunteer("A2", agentA2.id, postcode.id);
    volInactive = await makeVolunteer(
      "Inactive",
      agentInactive.id,
      postcode.id,
    );
    volOther = await makeVolunteer("Other", agentOther.id, postcode.id);
    volPoolNull = await makeVolunteer("PoolNull", null, postcode.id);
    if (need4deedAgentId) {
      volPoolPlatform = await makeVolunteer(
        "PoolPlatform",
        need4deedAgentId,
        postcode.id,
      );
    }

    [ovA1, ovOther] = await fastify.db.opportunityVolunteerRepository.save([
      new OpportunityVolunteer({
        opportunityId: oppA1.id,
        volunteerId: volA1.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
      new OpportunityVolunteer({
        opportunityId: oppOther.id,
        volunteerId: volOther.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
    ]);

    await fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId: ovA1.id,
        date: new Date("2026-11-01"),
        hours: 2.5,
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
      await fastify.db.activityLogRepository
        .createQueryBuilder()
        .delete()
        .where(
          "opportunity_volunteer_id IN (SELECT id FROM opportunity_volunteer WHERE opportunity_id IN (:...ids))",
          { ids: createdOpportunityIds },
        )
        .execute();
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
    if (testSkill) {
      await dataSource.getRepository(Skill).delete(testSkill.id);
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

  describe("GET /organization/:id/member", () => {
    const list = (orgId: number, cookie?: string) =>
      fastify.inject({
        method: "GET",
        url: `/organization/${orgId}/member`,
        ...(cookie ? { cookies: { [accessCookieName]: cookie } } : {}),
      });

    it("rejects unauthenticated and non-admin callers", async () => {
      expect((await list(orgMain.id)).statusCode).toBe(401);
      for (const cookie of [
        coordinatorCookie,
        traegerCookie,
        volunteerCookie,
      ]) {
        expect((await list(orgMain.id, cookie)).statusCode).toBe(403);
      }
    });

    it("404s for an unknown organization", async () => {
      expect((await list(999999999, adminCookie)).statusCode).toBe(404);
    });

    it("lists the active members with name, email, role, and status", async () => {
      const res = await list(orgMain.id, adminCookie);
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data).toEqual(
        expect.arrayContaining([
          {
            personId: traegerPerson.id,
            firstName: traegerPerson.firstName,
            lastName: traegerPerson.lastName,
            email: traegerPerson.email,
            role: AgentRoleType.MANAGER,
            status: AgentMembershipStatus.ACTIVE,
          },
          {
            personId: mixedPerson.id,
            firstName: mixedPerson.firstName,
            lastName: mixedPerson.lastName,
            email: mixedPerson.email,
            role: AgentRoleType.MANAGER,
            status: AgentMembershipStatus.ACTIVE,
          },
        ]),
      );
      expect(res.json()).not.toHaveProperty("count");
    });

    it("leaves out pending memberships", async () => {
      const res = await list(orgOther.id, adminCookie);
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toEqual([]);
    });

    it("sends the NGO login email over the person email, and a missing last name as null", async () => {
      const noEmailPerson = await fastify.db.personRepository.save(
        new Person({ firstName: `NoEmail${suffix}`, lastName: null }),
      );
      const otherEmailPerson = await fastify.db.personRepository.save(
        new Person({
          firstName: `OtherEmail${suffix}`,
          lastName: "Other",
          email: `person-only-${suffix}@traeger-test.example`,
        }),
      );
      createdPersonIds.push(noEmailPerson.id, otherEmailPerson.id);
      const { user: noEmailUser } = await makeUser("no-email", UserRole.AGENT, {
        person: noEmailPerson,
      });
      const { user: otherEmailUser } = await makeUser(
        "other-email",
        UserRole.AGENT,
        { person: otherEmailPerson },
      );
      await fastify.db.organizationPersonRepository.save(
        [noEmailPerson, otherEmailPerson].map(
          (person) =>
            new OrganizationPerson({
              organizationId: orgEmpty.id,
              personId: person.id,
              role: AgentRoleType.OTHER,
              status: AgentMembershipStatus.ACTIVE,
            }),
        ),
      );

      const res = await list(orgEmpty.id, adminCookie);
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toEqual([
        {
          personId: emptyTraegerPerson.id,
          firstName: emptyTraegerPerson.firstName,
          lastName: emptyTraegerPerson.lastName,
          email: emptyTraegerPerson.email,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        },
        {
          personId: noEmailPerson.id,
          firstName: noEmailPerson.firstName,
          lastName: null,
          email: noEmailUser.email,
          role: AgentRoleType.OTHER,
          status: AgentMembershipStatus.ACTIVE,
        },
        {
          personId: otherEmailPerson.id,
          firstName: otherEmailPerson.firstName,
          lastName: "Other",
          email: otherEmailUser.email,
          role: AgentRoleType.OTHER,
          status: AgentMembershipStatus.ACTIVE,
        },
      ]);
    });

    it("loads members without a Cartesian join", async () => {
      const queries = await captureSql(async () => {
        expect((await list(orgMain.id, adminCookie)).statusCode).toBe(200);
      });
      expect(maxToManyJoins(queries)).toBeLessThanOrEqual(1);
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

    it("dedupes /me organizationMemberships by organizationId (preferring MANAGER) and supports deleting a single role via ?role=...", async () => {
      for (const role of [AgentRoleType.OTHER, AgentRoleType.MANAGER]) {
        const res = await fastify.inject({
          method: "POST",
          url: `/organization/${orgMain.id}/member`,
          cookies: { [accessCookieName]: adminCookie },
          payload: { email: memberTargetUser.email, role },
        });
        expect(res.statusCode).toBe(201);
      }

      const meWithBothRoles = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: memberTargetCookie },
      });
      expect(meWithBothRoles.statusCode).toBe(200);
      expect(meWithBothRoles.json().data.organizationMemberships).toEqual([
        {
          organizationId: orgMain.id,
          organizationTitle: orgMain.title,
          role: AgentRoleType.MANAGER,
        },
      ]);

      const delOne = await fastify.inject({
        method: "DELETE",
        url: `/organization/${orgMain.id}/member/${memberTargetPerson.id}?role=${AgentRoleType.OTHER}`,
        cookies: { [accessCookieName]: adminCookie },
      });
      expect(delOne.statusCode).toBe(204);

      const delOneAgain = await fastify.inject({
        method: "DELETE",
        url: `/organization/${orgMain.id}/member/${memberTargetPerson.id}?role=${AgentRoleType.OTHER}`,
        cookies: { [accessCookieName]: adminCookie },
      });
      expect(delOneAgain.statusCode).toBe(404);

      const meAfterOne = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: memberTargetCookie },
      });
      expect(meAfterOne.json().data.organizationMemberships).toEqual([
        {
          organizationId: orgMain.id,
          organizationTitle: orgMain.title,
          role: AgentRoleType.MANAGER,
        },
      ]);

      const delRest = await fastify.inject({
        method: "DELETE",
        url: `/organization/${orgMain.id}/member/${memberTargetPerson.id}`,
        cookies: { [accessCookieName]: adminCookie },
      });
      expect(delRest.statusCode).toBe(204);

      for (const [orgId, role] of [
        [orgMain.id, AgentRoleType.MANAGER],
        [orgMain.id, AgentRoleType.OTHER],
        [orgEmpty.id, AgentRoleType.OTHER],
        [orgEmpty.id, AgentRoleType.VOLUNTEER_COORDINATOR],
      ] as const) {
        const res = await fastify.inject({
          method: "POST",
          url: `/organization/${orgId}/member`,
          cookies: { [accessCookieName]: adminCookie },
          payload: { email: memberTargetUser.email, role },
        });
        expect(res.statusCode).toBe(201);
      }

      const meMultiOrg = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { [accessCookieName]: memberTargetCookie },
      });
      expect(meMultiOrg.statusCode).toBe(200);
      expect(meMultiOrg.json().data.organizationMemberships).toEqual([
        {
          organizationId: orgMain.id,
          organizationTitle: orgMain.title,
          role: AgentRoleType.MANAGER,
        },
        {
          organizationId: orgEmpty.id,
          organizationTitle: orgEmpty.title,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
        },
      ]);

      for (const orgId of [orgMain.id, orgEmpty.id]) {
        expect(
          (
            await fastify.inject({
              method: "DELETE",
              url: `/organization/${orgId}/member/${memberTargetPerson.id}`,
              cookies: { [accessCookieName]: adminCookie },
            })
          ).statusCode,
        ).toBe(204);
      }
    });
  });

  describe("Träger scoped read access — GET /opportunity", () => {
    it("covers only claimed NGOs linked to their Träger, respects filter[agent], and masks PII", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: `/opportunity?filter[search]=${encodeURIComponent(suffix)}&limit=100`,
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
      expect(ids).not.toContain(oppInactive.id);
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

      const inactiveRes = await fastify.inject({
        method: "GET",
        url: `/opportunity/${oppInactive.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(inactiveRes.statusCode).toBe(404);

      const patchRes = await fastify.inject({
        method: "PATCH",
        url: `/opportunity/${oppA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
        payload: { title: "Should fail" },
      });
      expect(patchRes.statusCode).toBe(403);
    });

    it("hides accompanying appointment coordinates on GET /opportunity/map for Träger callers", async () => {
      const centroid = (await getDistrictCentroids([mapDistrictId])).get(
        mapDistrictId,
      );

      const traegerMap = await fastify.inject({
        method: "GET",
        url: `/opportunity/map?districtId=${mapDistrictId}&language=de&filter[agentId]=${agentA1.id}`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(traegerMap.statusCode).toBe(200);
      const traegerMarker = traegerMap
        .json()
        .data.markers.find((m: { children: { id: number }[] }) =>
          m.children.some((c) => c.id === oppA1Accompanying.id),
        );
      expect(traegerMarker).toBeDefined();
      expect(traegerMarker.lat).toBeCloseTo(centroid!.latitude!);
      expect(traegerMarker.lon).toBeCloseTo(centroid!.longitude!);

      const volunteerMap = await fastify.inject({
        method: "GET",
        url: `/opportunity/map?districtId=${mapDistrictId}&language=de&filter[agentId]=${agentA1.id}`,
        cookies: { [accessCookieName]: volunteerCookie },
      });
      expect(volunteerMap.statusCode).toBe(200);
      const volunteerAcc = volunteerMap
        .json()
        .data.markers.find((m: { children: { id: number }[] }) =>
          m.children.some((c) => c.id === oppA1Accompanying.id),
        );
      expect(volunteerAcc).toBeDefined();
      expect(volunteerAcc.lat).toBeCloseTo(centroid!.latitude!);
      expect(volunteerAcc.lon).toBeCloseTo(centroid!.longitude!);

      for (const cookie of [multiLocalityCookie, coordinatorCookie]) {
        const ownerMap = await fastify.inject({
          method: "GET",
          url: `/opportunity/map?districtId=${mapDistrictId}&language=de&filter[agentId]=${agentA1.id}`,
          cookies: { [accessCookieName]: cookie },
        });
        expect(ownerMap.statusCode).toBe(200);
        const ownerMarker = ownerMap
          .json()
          .data.markers.find((m: { children: { id: number }[] }) =>
            m.children.some((c) => c.id === oppA1Accompanying.id),
          );
        expect(ownerMarker).toBeDefined();
        expect(ownerMarker.lat).toBeCloseTo(Number(mapPostcode.latitude));
        expect(ownerMarker.lon).toBeCloseTo(Number(mapPostcode.longitude));
      }

      for (const cookie of [volunteerCookie, traegerCookie]) {
        const nonOwnerMap = await fastify.inject({
          method: "GET",
          url: `/opportunity/map?districtId=${mapDistrictId}&language=de&filter[agentId]=${agentA1.id}`,
          cookies: { [accessCookieName]: cookie },
        });
        expect(nonOwnerMap.statusCode).toBe(200);
        const regularMarker = nonOwnerMap
          .json()
          .data.markers.find((m: { children: { id: number }[] }) =>
            m.children.some((c) => c.id === oppA1.id),
          );
        expect(regularMarker).toBeDefined();
        expect(regularMarker.lat).toBeCloseTo(Number(mapPostcode.latitude));
        expect(regularMarker.lon).toBeCloseTo(Number(mapPostcode.longitude));
      }
    });

    it("does not leak Träger NGO or staff-authored opportunity comments via search to a group coordinator who is also a Träger member", async () => {
      const ownSecret = `OwnGroupCommentToken${suffix}`;
      const staffSecret = `StaffGroupCommentToken${suffix}`;
      const traegerSecret = `TraegerCommentToken${suffix}`;
      const group = await fastify.db.volunteerGroupRepository.save(
        new VolunteerGroup({
          title: `Group A1 ${suffix}`,
          agentId: agentA1.id,
        }),
      );
      const [ownComment, staffComment, traegerComment] =
        await fastify.db.commentRepository.save([
          new Comment({
            entityType: EntityTableName.OPPORTUNITY,
            entityId: oppA1.id,
            text: `Note containing ${ownSecret}`,
            userId: multiLocalityUser.id,
          }),
          new Comment({
            entityType: EntityTableName.OPPORTUNITY,
            entityId: oppA1.id,
            text: `Staff note containing ${staffSecret}`,
            userId: coordinatorUser.id,
          }),
          new Comment({
            entityType: EntityTableName.OPPORTUNITY,
            entityId: oppA2.id,
            text: `Note containing ${traegerSecret}`,
            userId: multiLocalityUser.id,
          }),
        ]);

      try {
        const ownHit = await fastify.inject({
          method: "GET",
          url: `/opportunity?filter[search]=${encodeURIComponent(ownSecret)}`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(ownHit.statusCode).toBe(200);
        expect(ownHit.json().data.map((o: { id: number }) => o.id)).toContain(
          oppA1.id,
        );

        const staffMiss = await fastify.inject({
          method: "GET",
          url: `/opportunity?filter[search]=${encodeURIComponent(staffSecret)}`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(staffMiss.statusCode).toBe(200);
        expect(
          staffMiss.json().data.map((o: { id: number }) => o.id),
        ).not.toContain(oppA1.id);

        const staffHit = await fastify.inject({
          method: "GET",
          url: `/opportunity?filter[search]=${encodeURIComponent(staffSecret)}`,
          cookies: { [accessCookieName]: coordinatorCookie },
        });
        expect(staffHit.statusCode).toBe(200);
        expect(staffHit.json().data.map((o: { id: number }) => o.id)).toContain(
          oppA1.id,
        );

        const traegerMiss = await fastify.inject({
          method: "GET",
          url: `/opportunity?filter[search]=${encodeURIComponent(traegerSecret)}`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(traegerMiss.statusCode).toBe(200);
        expect(
          traegerMiss.json().data.map((o: { id: number }) => o.id),
        ).not.toContain(oppA2.id);
      } finally {
        await fastify.db.commentRepository.delete([
          ownComment.id,
          staffComment.id,
          traegerComment.id,
        ]);
        await fastify.db.volunteerGroupRepository.delete(group.id);
      }
    });

    it("allows Träger users to read opportunity sub-resources (masked) while denying writes and other orgs", async () => {
      const linkedRes = await fastify.inject({
        method: "GET",
        url: `/opportunity/${oppA1.id}/volunteer-linked`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(linkedRes.statusCode).toBe(200);
      const linked = linkedRes.json().data as {
        volunteerId: number;
        name: string;
      }[];
      expect(linked.some((v) => v.volunteerId === volA1.id)).toBe(true);
      const linkedVol = linked.find((v) => v.volunteerId === volA1.id)!;
      expect(linkedVol.name).not.toContain("VolFirstA1");
      expect(linkedVol.name).not.toContain("VolLastA1");

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/opportunity/${oppOther.id}/volunteer-linked`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);

      const recRes = await fastify.inject({
        method: "GET",
        url: `/opportunity/${oppA1.id}/recommended-volunteers`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(recRes.statusCode).toBe(200);
      const recIds = (recRes.json().data as { id: number }[]).map((v) => v.id);
      expect(recIds).toContain(volA2.id);
      expect(recIds).not.toContain(volPoolNull.id);
      expect(recIds).not.toContain(volOther.id);
      const recVolA2 = (
        recRes.json().data as { id: number; name: string }[]
      ).find((v) => v.id === volA2.id)!;
      expect(recVolA2.name).not.toContain("VolFirstA2");

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/opportunity/${oppOther.id}/recommended-volunteers`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);

      const logReadRes = await fastify.inject({
        method: "GET",
        url: `/opportunity-volunteer/${ovA1.id}/activity-log`,
        cookies: { [accessCookieName]: traegerCookie },
      });
      expect(logReadRes.statusCode).toBe(200);
      expect(logReadRes.json().totalHours).toBe(2.5);

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/opportunity-volunteer/${ovOther.id}/activity-log`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);

      expect(
        (
          await fastify.inject({
            method: "POST",
            url: `/opportunity-volunteer/${ovA1.id}/activity-log`,
            cookies: { [accessCookieName]: traegerCookie },
            payload: { date: "2026-11-02", hours: 1 },
          })
        ).statusCode,
      ).toBe(404);

      expect(
        (
          await fastify.inject({
            method: "PATCH",
            url: `/opportunity-volunteer/${ovA1.id}`,
            cookies: { [accessCookieName]: traegerCookie },
            payload: { status: OpportunityVolunteerStatusType.ACTIVE },
          })
        ).statusCode,
      ).toBe(404);

      expect(
        (
          await fastify.inject({
            method: "DELETE",
            url: `/opportunity-volunteer/${ovA1.id}`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);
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
        url: `/volunteer?filter[skill]=${testSkill.id}&limit=100`,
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
      expect(ids).not.toContain(volInactive.id);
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
      const volData = ownRes.json().data;
      const person = volData.person;
      expect(person.firstName).toMatch(MASKED);
      expect(person.lastName).toMatch(MASKED);
      expect(person.email).toMatch(MASKED);
      expect(person.phone).toMatch(MASKED);
      expect(volData.infoAbout).toBe("");
      expect(volData.infoExperience).toBe("");
      expect(volData.goodConductCertificate).toBe(DocumentStatusType.UNDEFINED);
      expect(volData.measlesVaccination).toBe(DocumentStatusType.UNDEFINED);
      expect(volData.statusCgcProcess).toBeUndefined();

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

      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/volunteer/${volInactive.id}`,
            cookies: { [accessCookieName]: traegerCookie },
          })
        ).statusCode,
      ).toBe(404);
    });

    it("never exposes the need4deed pool to a Träger with no linked NGOs", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: `/volunteer?filter[skill]=${testSkill.id}&limit=100`,
        cookies: { [accessCookieName]: emptyTraegerCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ data: [], count: 0 });
    });
  });

  describe("Multi-locality NGO members and Posts chat remain unchanged", () => {
    it("plain NGO members still read infoAbout, infoExperience, CGC, and vaccination for pool volunteers while person PII stays masked", async () => {
      const volPoolRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volPoolNull.id}`,
        cookies: { [accessCookieName]: plainNgoCookie },
      });
      expect(volPoolRes.statusCode).toBe(200);
      const volData = volPoolRes.json().data;
      expect(volData.person.firstName).toMatch(MASKED);
      expect(volData.infoAbout).toBe(`Private about PoolNull ${suffix}`);
      expect(volData.infoExperience).toBe(
        `Private experience PoolNull ${suffix}`,
      );
      expect(volData.goodConductCertificate).toBe(DocumentStatusType.YES);
      expect(volData.measlesVaccination).toBe(DocumentStatusType.YES);
      expect(volData.statusCgcProcess).toBe(VolunteerStateCGCType.UPLOADED);
    });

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
      expect(volOwnRes.json().data.infoAbout).toBe(
        `Private about A1 ${suffix}`,
      );
      expect(volOwnRes.json().data.infoExperience).toBe(
        `Private experience A1 ${suffix}`,
      );
      expect(volOwnRes.json().data.goodConductCertificate).toBe(
        DocumentStatusType.YES,
      );
      expect(volOwnRes.json().data.measlesVaccination).toBe(
        DocumentStatusType.YES,
      );

      const volPoolRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volPoolNull.id}`,
        cookies: { [accessCookieName]: multiLocalityCookie },
      });
      expect(volPoolRes.statusCode).toBe(200);
      expect(volPoolRes.json().data.person.firstName).toMatch(MASKED);
      expect(volPoolRes.json().data.infoAbout).toBe(
        `Private about PoolNull ${suffix}`,
      );
      expect(volPoolRes.json().data.infoExperience).toBe(
        `Private experience PoolNull ${suffix}`,
      );
    });

    it("mixed NGO + Träger members keep need4deed pool access while also reading their Träger's other NGOs masked", async () => {
      const listRes = await fastify.inject({
        method: "GET",
        url: `/volunteer?filter[skill]=${testSkill.id}&limit=100`,
        cookies: { [accessCookieName]: mixedCookie },
      });
      expect(listRes.statusCode).toBe(200);
      const ids = (listRes.json().data as { id: number }[]).map((v) => v.id);
      expect(ids).toContain(volA1.id);
      expect(ids).toContain(volA2.id);
      expect(ids).toContain(volPoolNull.id);
      expect(ids).not.toContain(volOther.id);

      const ownRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volA1.id}`,
        cookies: { [accessCookieName]: mixedCookie },
      });
      expect(ownRes.statusCode).toBe(200);
      expect(ownRes.json().data.person.firstName).toBe("VolFirstA1");
      expect(ownRes.json().data.goodConductCertificate).toBe(
        DocumentStatusType.YES,
      );
      expect(ownRes.json().data.measlesVaccination).toBe(
        DocumentStatusType.YES,
      );

      const traegerVolRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volA2.id}`,
        cookies: { [accessCookieName]: mixedCookie },
      });
      expect(traegerVolRes.statusCode).toBe(200);
      expect(traegerVolRes.json().data.person.firstName).toMatch(MASKED);
      expect(traegerVolRes.json().data.infoAbout).toBe("");
      expect(traegerVolRes.json().data.infoExperience).toBe("");
      expect(traegerVolRes.json().data.goodConductCertificate).toBe(
        DocumentStatusType.UNDEFINED,
      );
      expect(traegerVolRes.json().data.measlesVaccination).toBe(
        DocumentStatusType.UNDEFINED,
      );
      expect(traegerVolRes.json().data.statusCgcProcess).toBeUndefined();

      const poolRes = await fastify.inject({
        method: "GET",
        url: `/volunteer/${volPoolNull.id}`,
        cookies: { [accessCookieName]: mixedCookie },
      });
      expect(poolRes.statusCode).toBe(200);
      expect(poolRes.json().data.person.firstName).toMatch(MASKED);
      expect(poolRes.json().data.infoAbout).toBe(
        `Private about PoolNull ${suffix}`,
      );
      expect(poolRes.json().data.infoExperience).toBe(
        `Private experience PoolNull ${suffix}`,
      );

      const nonSharingSuggestion = await fastify.inject({
        method: "POST",
        url: `/volunteer/${volA2.id}/suggestion-request`,
        cookies: { [accessCookieName]: mixedCookie },
        payload: { opportunityId: oppA1.id },
      });
      expect(nonSharingSuggestion.statusCode).toBe(404);
    });

    it("keeps notes, CGC/vaccination, and suggestion-request access for a mixed NGO + Träger member when the Träger peer is also a live sharing peer", async () => {
      const emailSpy = vi
        .spyOn(fastify.notify, "emailSuggestionRequest")
        .mockResolvedValue(undefined);
      const taggedSpy = vi
        .spyOn(fastify.notify, "tagged")
        .mockResolvedValue(undefined);
      await fastify.db.agentRepository.update([agentA1.id, agentA2.id], {
        sharesVolunteers: true,
      });
      try {
        const res = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volA2.id}`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(res.statusCode).toBe(200);
        const data = res.json().data;
        expect(data.person.firstName).toMatch(MASKED);
        expect(data.infoAbout).toBe(`Private about A2 ${suffix}`);
        expect(data.infoExperience).toBe(`Private experience A2 ${suffix}`);
        expect(data.goodConductCertificate).toBe(DocumentStatusType.YES);
        expect(data.measlesVaccination).toBe(DocumentStatusType.YES);

        const sharingSuggestion = await fastify.inject({
          method: "POST",
          url: `/volunteer/${volA2.id}/suggestion-request`,
          cookies: { [accessCookieName]: mixedCookie },
          payload: { opportunityId: oppA1.id },
        });
        expect(sharingSuggestion.statusCode).toBe(201);

        await fastify.db.agentRepository.update(agentA2.id, {
          sharesVolunteers: false,
        });
        const oneSidedOwnerOff = await fastify.inject({
          method: "POST",
          url: `/volunteer/${volA2.id}/suggestion-request`,
          cookies: { [accessCookieName]: mixedCookie },
          payload: { opportunityId: oppA1.id },
        });
        expect(oneSidedOwnerOff.statusCode).toBe(404);

        await fastify.db.agentRepository.update(agentA1.id, {
          sharesVolunteers: false,
        });
        await fastify.db.agentRepository.update(agentA2.id, {
          sharesVolunteers: true,
        });
        const oneSidedRequesterOff = await fastify.inject({
          method: "POST",
          url: `/volunteer/${volA2.id}/suggestion-request`,
          cookies: { [accessCookieName]: mixedCookie },
          payload: { opportunityId: oppA1.id },
        });
        expect(oneSidedRequesterOff.statusCode).toBe(404);
      } finally {
        emailSpy.mockRestore();
        taggedSpy.mockRestore();
        const comments = await fastify.db.commentRepository.find({
          where: {
            entityType: EntityTableName.VOLUNTEER,
            entityId: volA2.id,
          },
        });
        if (comments.length > 0) {
          const commentIds = comments.map(({ id }) => id);
          await fastify.db.commentRepository.manager
            .getRepository(CommentPerson)
            .delete({ commentId: In(commentIds) });
          await fastify.db.commentRepository.delete({ id: In(commentIds) });
        }
        await fastify.db.agentRepository.update([agentA1.id, agentA2.id], {
          sharesVolunteers: false,
        });
      }
    });

    it("filters out-of-scope opportunities from GET /volunteer/:id/opportunity-linked for Träger callers while leaving own-NGO volunteers unchanged", async () => {
      const testMatches = await fastify.db.opportunityVolunteerRepository.save([
        new OpportunityVolunteer({
          opportunityId: oppOther.id,
          volunteerId: volA1.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
        new OpportunityVolunteer({
          opportunityId: oppA2.id,
          volunteerId: volA2.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
        new OpportunityVolunteer({
          opportunityId: oppOther.id,
          volunteerId: volA2.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      ]);
      try {
        const traegerLinked = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volA1.id}/opportunity-linked`,
          cookies: { [accessCookieName]: traegerCookie },
        });
        expect(traegerLinked.statusCode).toBe(200);
        const oppIds = (
          traegerLinked.json().data as { opportunityId: number }[]
        ).map((item) => item.opportunityId);
        expect(oppIds).toContain(oppA1.id);
        expect(oppIds).not.toContain(oppOther.id);

        const mixedOnTraegerVol = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volA2.id}/opportunity-linked`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(mixedOnTraegerVol.statusCode).toBe(200);
        const mixedTraegerOppIds = (
          mixedOnTraegerVol.json().data as { opportunityId: number }[]
        ).map((item) => item.opportunityId);
        expect(mixedTraegerOppIds).toContain(oppA2.id);
        expect(mixedTraegerOppIds).not.toContain(oppOther.id);

        const mixedOwnVol = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volA1.id}/opportunity-linked`,
          cookies: { [accessCookieName]: mixedCookie },
        });
        expect(mixedOwnVol.statusCode).toBe(200);
        const mixedOwnOppIds = (
          mixedOwnVol.json().data as { opportunityId: number }[]
        ).map((item) => item.opportunityId);
        expect(mixedOwnOppIds).toContain(oppA1.id);
        expect(mixedOwnOppIds).toContain(oppOther.id);

        const plainOwnVol = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volA1.id}/opportunity-linked`,
          cookies: { [accessCookieName]: plainNgoCookie },
        });
        expect(plainOwnVol.statusCode).toBe(200);
        const plainOppIds = (
          plainOwnVol.json().data as { opportunityId: number }[]
        ).map((item) => item.opportunityId);
        expect(plainOppIds).toContain(oppA1.id);
        expect(plainOppIds).toContain(oppOther.id);
      } finally {
        await fastify.db.opportunityVolunteerRepository.delete(
          testMatches.map(({ id }) => id),
        );
      }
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
