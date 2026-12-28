import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  CommunicationType,
  ContactMethodType,
  ContactType,
  DocumentType,
  LangProficiency,
  LangPurpose,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  RECOMMENDED_MATCHES_MAX_LIMIT,
  UserRole,
  VolunteerStateCommunicationType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Communication from "../../../data/entity/communication.entity";
import Deal from "../../../data/entity/deal.entity";
import Document from "../../../data/entity/document.entity";
import EmailMessage from "../../../data/entity/email-message.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import DealActivity from "../../../data/entity/m2m/deal-activity";
import DealDistrict from "../../../data/entity/m2m/deal-district";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OrganizationPerson from "../../../data/entity/m2m/organization-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import Activity from "../../../data/entity/profile/activity.entity";
import User from "../../../data/entity/user.entity";
import VolunteerGroup from "../../../data/entity/volunteer-group.entity";
import VolunteerAuditLog from "../../../data/entity/volunteer/volunteer-audit-log.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { mockDocumentUrl } from "../../../server/utils";
import { erasedEmailFor } from "../../../server/utils/data/erase-person-pii";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

type AgentKey = "home" | "other" | "dormant";
type OpportunityKey =
  | "homeMatch"
  | "homeSearching"
  | "otherSearching"
  | "dormantMatch";
type Caller =
  | "home"
  | "colleague"
  | "other"
  | "dormant"
  | "coordinator"
  | "admin"
  | "volunteerSelf"
  | "volunteerOther"
  | "plainUser";
type VolunteerKey =
  | "owned"
  | "matched"
  | "active"
  | "past"
  | "pending"
  | "stranger"
  | "otherOwned"
  | "dormantOwned";

const MEMBERSHIPS: Partial<Record<Caller, AgentKey>> = {
  home: "home",
  colleague: "home",
  other: "other",
  dormant: "dormant",
};

const ROLES: Record<Caller, UserRole> = {
  home: UserRole.AGENT,
  colleague: UserRole.AGENT,
  other: UserRole.AGENT,
  dormant: UserRole.AGENT,
  coordinator: UserRole.COORDINATOR,
  admin: UserRole.ADMIN,
  volunteerSelf: UserRole.VOLUNTEER,
  volunteerOther: UserRole.VOLUNTEER,
  plainUser: UserRole.USER,
};

describe("NGO volunteer profile sections", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();

  const agents = {} as Record<AgentKey, Agent>;
  const opportunities = {} as Record<OpportunityKey, Opportunity>;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const volunteerPersons = {} as Record<VolunteerKey, Person>;
  const matches = {} as Partial<Record<VolunteerKey, OpportunityVolunteer>>;
  const cookies = {} as Record<Caller, string>;
  const userIds = {} as Record<Caller, number>;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  let homeAgentComm: Communication;
  let ownedCoordComm: Communication;
  let ownedUnauthoredComm: Communication;
  let matchedCoordComm: Communication;
  let matchedColleagueComm: Communication;
  let matchedOwnOppComm: Communication;
  let matchedOtherOppComm: Communication;

  const inject = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    as: Caller,
    payload?: object,
  ) =>
    fastify.inject({
      method,
      url,
      ...(payload ? { payload } : {}),
      cookies: { [accessCookieName]: cookies[as] },
    });

  const login = async (email: string) => {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    const cookie = res.cookies.find((c) => c.name === accessCookieName)?.value;
    if (!cookie) {
      throw new Error(`Login failed for ${email}`);
    }
    return cookie;
  };

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const district = await firstSeeded(fastify.db.districtRepository);
    const rareLanguages = await fastify.db.languageRepository.find({
      where: { isoCode: In(["uk", "ar", "fa"]) },
    });
    const nonGermanActivity = (
      await getRepository(dataSource, Activity).find({
        relations: ["category"],
      })
    ).find((a) => a.category?.title !== "de-lng-support")!;

    const attachMatchingSignals = async (
      dealId: number,
      purpose: LangPurpose,
    ) => {
      await getRepository(dataSource, DealLanguage).save(
        rareLanguages.map(
          (l) =>
            new DealLanguage({
              dealId,
              languageId: l.id,
              purpose,
              proficiency: LangProficiency.FLUENT,
            }),
        ),
      );
      await getRepository(dataSource, DealDistrict).save(
        new DealDistrict({ dealId, districtId: district.id }),
      );
      await getRepository(dataSource, DealActivity).save(
        new DealActivity({ dealId, activityId: nonGermanActivity.id }),
      );
    };

    for (const key of ["home", "other", "dormant"] as AgentKey[]) {
      agents[key] = await fastify.db.agentRepository.save(
        new Agent({
          title: `Profile Sections Agent ${key} ${suffix}`,
          engagementStatus:
            key === "dormant"
              ? AgentEngagementStatusType.INACTIVE
              : AgentEngagementStatusType.ACTIVE,
        }),
      );
    }

    const oppSpecs: Record<
      OpportunityKey,
      { agent: AgentKey; status: OpportunityStatusType }
    > = {
      homeMatch: { agent: "home", status: OpportunityStatusType.ACTIVE },
      homeSearching: { agent: "home", status: OpportunityStatusType.SEARCHING },
      otherSearching: {
        agent: "other",
        status: OpportunityStatusType.SEARCHING,
      },
      dormantMatch: { agent: "dormant", status: OpportunityStatusType.ACTIVE },
    };
    for (const [key, spec] of Object.entries(oppSpecs) as [
      OpportunityKey,
      { agent: AgentKey; status: OpportunityStatusType },
    ][]) {
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
      );
      deals.push(deal);
      if (spec.status === OpportunityStatusType.SEARCHING) {
        await attachMatchingSignals(deal.id, LangPurpose.GENERAL);
      }
      opportunities[key] = await fastify.db.opportunityRepository.save(
        new Opportunity({
          title: `Profile Sections Opp ${key} ${suffix}`,
          type: OpportunityType.REGULAR,
          status: spec.status,
          agentId: agents[spec.agent].id,
          dealId: deal.id,
        }),
      );
    }

    const owners: Record<VolunteerKey, number | null> = {
      owned: agents.home.id,
      matched: null,
      active: null,
      past: null,
      pending: null,
      stranger: null,
      otherOwned: agents.other.id,
      dormantOwned: agents.dormant.id,
    };
    for (const [key, ownerAgentId] of Object.entries(owners) as [
      VolunteerKey,
      number | null,
    ][]) {
      const person = await fastify.db.personRepository.save(
        new Person({
          firstName: `Vol${key}`,
          lastName: `Sec${suffix}`,
          email: `vol-${key}-${suffix}@test.need4deed.org`,
        }),
      );
      persons.push(person);
      volunteerPersons[key] = person;
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      deals.push(deal);
      await attachMatchingSignals(deal.id, LangPurpose.GENERAL);
      volunteers[key] = await fastify.db.volunteerRepository.save(
        new Volunteer({
          dealId: deal.id,
          personId: person.id,
          ownerAgentId,
          statusEngagement: VolunteerStateEngagementType.AVAILABLE,
          statusTypes: [OpportunityType.REGULAR],
        }),
      );
    }

    const pwHash = await hashPassword(PASSWORD);
    for (const caller of Object.keys(ROLES) as Caller[]) {
      let person: Person;
      if (caller === "volunteerSelf") {
        person = volunteerPersons.matched;
      } else if (caller === "volunteerOther") {
        person = volunteerPersons.stranger;
      } else {
        person = await fastify.db.personRepository.save(
          new Person({ firstName: "Caller", lastName: `${caller}${suffix}` }),
        );
        persons.push(person);
      }
      const email = `profile-sec-${caller}-${suffix}@test.need4deed.org`;
      const user = await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role: ROLES[caller],
          isActive: true,
          personId: person.id,
        }),
      );
      userIds[caller] = user.id;
      const agentKey = MEMBERSHIPS[caller];
      if (agentKey) {
        await fastify.db.agentPersonRepository.save(
          new AgentPerson({
            agentId: agents[agentKey].id,
            personId: person.id,
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
      }
      cookies[caller] = await login(email);
    }

    const matchSpecs: [
      VolunteerKey,
      OpportunityKey,
      OpportunityVolunteerStatusType,
    ][] = [
      ["owned", "homeMatch", OpportunityVolunteerStatusType.ACTIVE],
      ["matched", "homeMatch", OpportunityVolunteerStatusType.MATCHED],
      ["active", "homeMatch", OpportunityVolunteerStatusType.ACTIVE],
      ["past", "homeMatch", OpportunityVolunteerStatusType.PAST],
      ["pending", "homeMatch", OpportunityVolunteerStatusType.PENDING],
      ["dormantOwned", "dormantMatch", OpportunityVolunteerStatusType.ACTIVE],
    ];
    for (const [volKey, oppKey, status] of matchSpecs) {
      matches[volKey] = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers[volKey].id,
          opportunityId: opportunities[oppKey].id,
          status,
        }),
      );
    }

    for (const key of ["owned", "matched", "active", "past"] as const) {
      await fastify.db.documentRepository.save(
        new Document({
          volunteerId: volunteers[key].id,
          type: DocumentType.CGC,
          originalName: `${key}-cgc.pdf`,
          mimeType: "application/pdf",
          s3Key: `dev/${volunteers[key].id}/cgc.pdf`,
        }),
      );
      await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers[key].id,
          type: "contact_details_changed",
          detail: `Seeded audit for ${key} ${suffix}`,
          occurredAt: new Date(),
        }),
      );
    }

    homeAgentComm = await fastify.db.communicationRepository.save(
      new Communication({
        agentId: agents.home.id,
        userId: userIds.home,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );
    ownedCoordComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.owned.id,
        userId: userIds.coordinator,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );
    ownedUnauthoredComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.owned.id,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );
    matchedCoordComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.matched.id,
        userId: userIds.coordinator,
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );
    matchedColleagueComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.matched.id,
        agentId: agents.home.id,
        userId: userIds.colleague,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );
    matchedOwnOppComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.matched.id,
        opportunityId: opportunities.homeMatch.id,
        userId: userIds.coordinator,
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.MATCHED,
      }),
    );
    matchedOtherOppComm = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteers.matched.id,
        opportunityId: opportunities.otherSearching.id,
        userId: userIds.coordinator,
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.FIRST_INQUIRY,
      }),
    );
    await fastify.db.volunteerAuditLogRepository.save([
      new VolunteerAuditLog({
        volunteerId: volunteers.matched.id,
        opportunityId: opportunities.homeMatch.id,
        type: "opportunity_status_changed",
        detail: `Linked to opportunity "${opportunities.homeMatch.title}" as opp-matched.`,
        occurredAt: new Date(),
      }),
      new VolunteerAuditLog({
        volunteerId: volunteers.matched.id,
        opportunityId: opportunities.otherSearching.id,
        type: "opportunity_status_changed",
        detail: `Linked to opportunity "${opportunities.otherSearching.title}" as opp-pending.`,
        occurredAt: new Date(),
      }),
      new VolunteerAuditLog({
        volunteerId: volunteers.matched.id,
        type: "agent_linked",
        detail: `Connected to ${agents.other.title} (id:${agents.other.id}).`,
        occurredAt: new Date(),
      }),
      new VolunteerAuditLog({
        volunteerId: volunteers.matched.id,
        type: "owner_changed",
        detail: `Owner changed from need4deed to ${agents.other.title} (id:${agents.other.id}).`,
        occurredAt: new Date(),
      }),
    ]);
  });

  afterAll(async () => {
    if (!fastify) {
      return;
    }
    const volunteerIds = Object.values(volunteers).map(({ id }) => id);
    const opportunityIds = Object.values(opportunities).map(({ id }) => id);
    const matchIds = Object.values(matches)
      .filter((m): m is OpportunityVolunteer => Boolean(m))
      .map(({ id }) => id);
    if (matchIds.length) {
      await fastify.db.activityLogRepository.delete({
        opportunityVolunteerId: In(matchIds),
      });
    }
    await fastify.db.documentRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.communicationRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.communicationRepository.delete({
      agentId: In(Object.values(agents).map(({ id }) => id)),
    });
    await fastify.db.volunteerAuditLogRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.opportunityRepository.delete({ id: In(opportunityIds) });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    const personIds = persons.map(({ id }) => id);
    await fastify.db.agentPersonRepository.delete({
      personId: In(personIds),
    });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({
      id: In(Object.values(agents).map(({ id }) => id)),
    });
    await fastify.close();
  });

  describe("documents", () => {
    it.each(["owned", "matched", "active", "past"] as VolunteerKey[])(
      "lets an active NGO read GET /volunteer/:id/doc for %s volunteer",
      async (key) => {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers[key].id}/doc`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
        const docs = res.json().data as { originalName: string; url: string }[];
        expect(docs.map((d) => d.originalName)).toContain(`${key}-cgc.pdf`);
        expect(docs[0].url).toContain(
          `/volunteer/${volunteers[key].id}/doc/download`,
        );
      },
    );

    it("rejects GET /volunteer/:id/doc for pending, stranger, other-NGO, and inactive-NGO callers", async () => {
      expect(
        (await inject("GET", `/volunteer/${volunteers.pending.id}/doc`, "home"))
          .statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.stranger.id}/doc`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/doc`,
            "home",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (await inject("GET", `/volunteer/${volunteers.owned.id}/doc`, "other"))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc`,
            "other",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.dormantOwned.id}/doc`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
    });

    it("preserves staff and volunteer-self access on GET /volunteer/:id/doc", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.owned.id}/doc`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc`,
            "volunteerSelf",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc`,
            "volunteerOther",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc`,
            "plainUser",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await fastify.inject({
            method: "GET",
            url: `/volunteer/${volunteers.matched.id}/doc`,
          })
        ).statusCode,
      ).toBe(401);
    });

    it("allows GET /volunteer/:id/doc/download for own and matched NGOs, serves only the mock document, and rejects unauthorized callers", async () => {
      const validUrl = encodeURIComponent(mockDocumentUrl);
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(
          async () => new Response("pdf-bytes", { status: 200 }),
        );
      try {
        for (const key of ["owned", "matched", "past"] as VolunteerKey[]) {
          const res = await inject(
            "GET",
            `/volunteer/${volunteers[key].id}/doc/download?url=${validUrl}`,
            "home",
          );
          expect(res.statusCode).toBe(200);
        }
        fetchSpy.mockClear();
        const badUrl = encodeURIComponent("https://evil.example.com/secret");
        const badUrlRes = await inject(
          "GET",
          `/volunteer/${volunteers.owned.id}/doc/download?url=${badUrl}`,
          "home",
        );
        expect(badUrlRes.statusCode).toBe(200);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy.mock.calls[0][0]).toBe(mockDocumentUrl);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.pending.id}/doc/download?url=${validUrl}`,
              "home",
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.matched.id}/doc/download?url=${validUrl}`,
              "other",
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.dormantOwned.id}/doc/download?url=${validUrl}`,
              "dormant",
            )
          ).statusCode,
        ).toBe(403);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("allows document upload-meta and delete only for own active NGO volunteers", async () => {
      const query = `mimeType=application/pdf&originalName=id.pdf&type=${DocumentType.PASSPORT_ID}`;
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.owned.id}/doc/upload-meta?${query}`,
            "home",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc/upload-meta?${query}`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.past.id}/doc/upload-meta?${query}`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.dormantOwned.id}/doc/upload-meta?${query}`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc/upload-meta?${query}`,
            "volunteerSelf",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/doc/upload-meta?${query}`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(200);

      const passport = await fastify.db.documentRepository.save(
        new Document({
          volunteerId: volunteers.owned.id,
          type: DocumentType.PASSPORT_ID,
          originalName: "owned-passport.pdf",
          mimeType: "application/pdf",
          s3Key: `dev/${volunteers.owned.id}/passport.pdf`,
        }),
      );
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${volunteers.matched.id}/doc/${DocumentType.CGC}`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${volunteers.matched.id}/doc`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${volunteers.dormantOwned.id}/doc`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/not-an-id/doc/s3-upload-mock`,
            "home",
            {},
          )
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${volunteers.owned.id}/doc/${DocumentType.PASSPORT_ID}`,
            "home",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        await fastify.db.documentRepository.existsBy({ id: passport.id }),
      ).toBe(false);
    });

    it("keeps POST /volunteer/:id/doc/application-email staff-only", async () => {
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.owned.id}/doc/application-email`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.matched.id}/doc/application-email`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
    });
  });

  describe("communications", () => {
    it.each(["owned", "matched", "active", "past"] as VolunteerKey[])(
      "lets an active NGO read GET /volunteer/:id/communication for %s volunteer",
      async (key) => {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers[key].id}/communication`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
      },
    );

    it("rejects GET /volunteer/:id/communication for pending, stranger, other-NGO, and inactive-NGO callers", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.pending.id}/communication`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.stranger.id}/communication`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/communication`,
            "home",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/communication`,
            "other",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.dormantOwned.id}/communication`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
    });

    it("filters out staff, owner-NGO unlinked, and other NGOs' opportunity communications for matched NGOs", async () => {
      const res = await inject(
        "GET",
        `/volunteer/${volunteers.matched.id}/communication`,
        "home",
      );
      expect(res.statusCode, res.body).toBe(200);
      const ids = (res.json().data as { id: number }[]).map((c) => c.id);
      expect(ids).toContain(matchedOwnOppComm.id);
      expect(ids).toContain(matchedColleagueComm.id);
      expect(ids).not.toContain(matchedCoordComm.id);
      expect(ids).not.toContain(matchedOtherOppComm.id);

      const ownerUnlinkedComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: volunteers.otherOwned.id,
          userId: userIds.other,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          communicationType: CommunicationType.STATUS_UPDATE,
        }),
      );
      const crossMatch = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers.otherOwned.id,
          opportunityId: opportunities.homeMatch.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );
      try {
        const crossRes = await inject(
          "GET",
          `/volunteer/${volunteers.otherOwned.id}/communication`,
          "home",
        );
        expect(crossRes.statusCode, crossRes.body).toBe(200);
        const crossIds = (crossRes.json().data as { id: number }[]).map(
          (c) => c.id,
        );
        expect(crossIds).not.toContain(ownerUnlinkedComm.id);
      } finally {
        await fastify.db.opportunityVolunteerRepository.delete({
          id: crossMatch.id,
        });
        await fastify.db.communicationRepository.delete({
          id: ownerUnlinkedComm.id,
        });
      }
    });

    it("ignores extra id/agentId/opportunityId/userId fields on POST /volunteer/:id/communication", async () => {
      const res = await inject(
        "POST",
        `/volunteer/${volunteers.owned.id}/communication`,
        "home",
        {
          id: matchedCoordComm.id,
          agentId: agents.other.id,
          opportunityId: opportunities.otherSearching.id,
          userId: userIds.coordinator,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          date: new Date().toISOString(),
        },
      );
      expect(res.statusCode, res.body).toBe(201);
      const created = res.json().data;
      expect(created.id).not.toBe(matchedCoordComm.id);
      expect(created.volunteerId).toBe(volunteers.owned.id);
      expect(created.userId).toBe(userIds.home);
      expect(created.agentId).toBe(agents.home.id);
      expect(created.opportunityId).toBeUndefined();
      const agentCommsRes = await inject(
        "GET",
        `/agent/${agents.home.id}/communication`,
        "home",
      );
      expect(agentCommsRes.statusCode, agentCommsRes.body).toBe(200);
      expect(
        (agentCommsRes.json().data as { id: number }[]).map((c) => c.id),
      ).not.toContain(created.id);
      const untouched =
        await fastify.db.communicationRepository.findOneByOrFail({
          id: matchedCoordComm.id,
        });
      expect(untouched.volunteerId).toBe(volunteers.matched.id);
      expect(untouched.userId).toBe(userIds.coordinator);
      await fastify.db.communicationRepository.delete({ id: created.id });
    });

    it("returns 404 for staff on hidden NGO volunteer communications and uniform 404 for other NGOs", async () => {
      const staffRes = await inject(
        "PATCH",
        `/communication/${ownedCoordComm.id}`,
        "coordinator",
        { contactMethod: ContactMethodType.EMAIL },
      );
      expect(staffRes.statusCode).toBe(404);

      const otherNgoRes = await inject(
        "PATCH",
        `/communication/${ownedCoordComm.id}`,
        "other",
        { contactMethod: ContactMethodType.EMAIL },
      );
      expect(otherNgoRes.statusCode).toBe(404);
      expect(otherNgoRes.json().message).toBe(
        `Communication with id:${ownedCoordComm.id} not found.`,
      );
    });

    it("preserves staff and volunteer-self access on GET /volunteer/:id/communication", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/communication`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.owned.id}/communication`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/communication`,
            "volunteerSelf",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/communication`,
            "volunteerOther",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            "/volunteer/999999999/communication",
            "coordinator",
          )
        ).statusCode,
      ).toBe(404);
    });

    it("allows POST/PATCH/DELETE communication only for own active NGO volunteers and own authored entries", async () => {
      const payload = {
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.VIDEO_CALL,
        communicationType: CommunicationType.BRIEF,
        date: new Date().toISOString(),
      };
      const createdRes = await inject(
        "POST",
        `/volunteer/${volunteers.owned.id}/communication`,
        "home",
        payload,
      );
      expect(createdRes.statusCode, createdRes.body).toBe(201);
      const createdId = createdRes.json().data.id as number;
      expect(
        (
          await fastify.db.volunteerRepository.findOneByOrFail({
            id: volunteers.owned.id,
          })
        ).statusCommunication,
      ).toBe(VolunteerStateCommunicationType.BRIEFED);

      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.matched.id}/communication`,
            "home",
            payload,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.past.id}/communication`,
            "home",
            payload,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.pending.id}/communication`,
            "home",
            payload,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.dormantOwned.id}/communication`,
            "dormant",
            payload,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.matched.id}/communication`,
            "volunteerSelf",
            payload,
          )
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await inject("PATCH", `/communication/${createdId}`, "home", {
            contactMethod: ContactMethodType.PHONE,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject("PATCH", `/communication/${createdId}`, "colleague", {
            contactMethod: ContactMethodType.EMAIL,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/communication/${ownedCoordComm.id}`, "home", {
            contactMethod: ContactMethodType.EMAIL,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "PATCH",
            `/communication/${ownedUnauthoredComm.id}`,
            "home",
            { contactMethod: ContactMethodType.EMAIL },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/communication/${homeAgentComm.id}`, "home", {
            contactMethod: ContactMethodType.EMAIL,
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "PATCH",
            `/communication/${matchedCoordComm.id}`,
            "home",
            { contactMethod: ContactMethodType.PHONE },
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "DELETE",
            `/communication/${ownedUnauthoredComm.id}`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/communication/${homeAgentComm.id}`, "home"))
          .statusCode,
      ).toBe(404);
      expect(
        (await inject("DELETE", `/communication/${createdId}`, "home"))
          .statusCode,
      ).toBe(200);

      const oppLinkedSelfAuthored =
        await fastify.db.communicationRepository.save(
          new Communication({
            volunteerId: volunteers.owned.id,
            opportunityId: opportunities.homeMatch.id,
            userId: userIds.home,
            contactType: ContactType.CALL,
            contactMethod: ContactMethodType.PHONE,
            communicationType: CommunicationType.STATUS_UPDATE,
          }),
        );
      try {
        expect(
          (
            await inject(
              "PATCH",
              `/communication/${oppLinkedSelfAuthored.id}`,
              "home",
              { contactMethod: ContactMethodType.EMAIL },
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "DELETE",
              `/communication/${oppLinkedSelfAuthored.id}`,
              "home",
            )
          ).statusCode,
        ).toBe(404);
      } finally {
        await fastify.db.communicationRepository.delete({
          id: oppLinkedSelfAuthored.id,
        });
      }
    });

    it("hides owner-NGO communications authored by a dual-NGO member from a matched-only NGO member", async () => {
      const dualPerson = await fastify.db.personRepository.save(
        new Person({
          firstName: "DualMember",
          lastName: `Comm${suffix}`,
          email: `dualcomm-${suffix}@test.need4deed.org`,
        }),
      );
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: agents.other.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: agents.home.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const dualUser = await fastify.db.userRepository.save(
        new User({
          email: `dualcomm-${suffix}@test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: dualPerson.id,
        }),
      );
      const loginRes = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: dualUser.email, password: PASSWORD },
      });
      const dualCookie = loginRes.cookies.find(
        (c) => c.name === accessCookieName,
      )!.value;
      const crossMatch = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers.otherOwned.id,
          opportunityId: opportunities.homeMatch.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );
      let createdCommId: number | undefined;
      try {
        const postRes = await fastify.inject({
          method: "POST",
          url: `/volunteer/${volunteers.otherOwned.id}/communication`,
          cookies: { [accessCookieName]: dualCookie },
          payload: {
            contactType: ContactType.CALL,
            contactMethod: ContactMethodType.PHONE,
            communicationType: CommunicationType.STATUS_UPDATE,
            date: new Date().toISOString(),
          },
        });
        expect(postRes.statusCode, postRes.body).toBe(201);
        createdCommId = postRes.json().data.id as number;
        expect(postRes.json().data.agentId).toBe(agents.other.id);

        const homeRes = await inject(
          "GET",
          `/volunteer/${volunteers.otherOwned.id}/communication`,
          "home",
        );
        expect(homeRes.statusCode, homeRes.body).toBe(200);
        expect(
          (homeRes.json().data as { id: number }[]).map((c) => c.id),
        ).not.toContain(createdCommId);

        const otherRes = await inject(
          "GET",
          `/volunteer/${volunteers.otherOwned.id}/communication`,
          "other",
        );
        expect(otherRes.statusCode, otherRes.body).toBe(200);
        expect(
          (otherRes.json().data as { id: number }[]).map((c) => c.id),
        ).toContain(createdCommId);

        const otherAgentCommsRes = await inject(
          "GET",
          `/agent/${agents.other.id}/communication`,
          "other",
        );
        expect(otherAgentCommsRes.statusCode, otherAgentCommsRes.body).toBe(
          200,
        );
        expect(
          (otherAgentCommsRes.json().data as { id: number }[]).map((c) => c.id),
        ).not.toContain(createdCommId);
      } finally {
        if (createdCommId) {
          await fastify.db.communicationRepository.delete({
            id: createdCommId,
          });
        }
        await fastify.db.opportunityVolunteerRepository.delete({
          id: crossMatch.id,
        });
        await fastify.db.agentPersonRepository.delete({
          personId: dualPerson.id,
        });
        await fastify.db.userRepository.delete({ id: dualUser.id });
        await fastify.db.personRepository.delete({ id: dualPerson.id });
      }
    });

    it("refuses NGO communication writes on an erased volunteer without leaking 409 to unauthorized callers", async () => {
      const postcode = await firstSeeded(fastify.db.postcodeRepository);
      const erasedPerson = await fastify.db.personRepository.save(
        new Person({ firstName: "[deleted]", lastName: null }),
      );
      const erasedDeal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      const erasedVolunteer = await fastify.db.volunteerRepository.save(
        new Volunteer({
          personId: erasedPerson.id,
          dealId: erasedDeal.id,
          ownerAgentId: agents.home.id,
          statusCommunication: VolunteerStateCommunicationType.CALLED,
        }),
      );
      const erasedUser = await fastify.db.userRepository.save(
        new User({
          email: `erased-temp-${suffix}@test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.VOLUNTEER,
          isActive: false,
          personId: erasedPerson.id,
        }),
      );
      await fastify.db.userRepository.update(
        { id: erasedUser.id },
        { email: erasedEmailFor(erasedUser.id) },
      );
      const existingComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: erasedVolunteer.id,
          agentId: agents.home.id,
          userId: userIds.home,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          communicationType: CommunicationType.STATUS_UPDATE,
        }),
      );
      try {
        expect(
          (
            await inject(
              "POST",
              `/volunteer/${erasedVolunteer.id}/communication`,
              "home",
              {
                contactType: ContactType.CALL,
                contactMethod: ContactMethodType.PHONE,
                communicationType: CommunicationType.BRIEF,
                date: new Date().toISOString(),
              },
            )
          ).statusCode,
        ).toBe(409);
        expect(
          (
            await inject("PATCH", `/communication/${existingComm.id}`, "home", {
              communicationType: CommunicationType.BRIEF,
            })
          ).statusCode,
        ).toBe(409);
        expect(
          (await inject("DELETE", `/communication/${existingComm.id}`, "home"))
            .statusCode,
        ).toBe(409);
        expect(
          (
            await inject(
              "PATCH",
              `/communication/${existingComm.id}`,
              "other",
              { communicationType: CommunicationType.BRIEF },
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await fastify.db.volunteerRepository.findOneByOrFail({
              id: erasedVolunteer.id,
            })
          ).statusCommunication,
        ).toBe(VolunteerStateCommunicationType.CALLED);
      } finally {
        await fastify.db.communicationRepository.delete({
          volunteerId: erasedVolunteer.id,
        });
        await fastify.db.volunteerRepository.delete({ id: erasedVolunteer.id });
        await fastify.db.dealRepository.delete({ id: erasedDeal.id });
        await fastify.db.userRepository.delete({ id: erasedUser.id });
        await fastify.db.personRepository.delete({ id: erasedPerson.id });
      }
    });

    it("allows staff to PATCH and DELETE communications on an erased platform volunteer", async () => {
      const postcode = await firstSeeded(fastify.db.postcodeRepository);
      const erasedPerson = await fastify.db.personRepository.save(
        new Person({ firstName: "[deleted]", lastName: null }),
      );
      const erasedDeal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      const erasedVolunteer = await fastify.db.volunteerRepository.save(
        new Volunteer({
          personId: erasedPerson.id,
          dealId: erasedDeal.id,
        }),
      );
      const erasedUser = await fastify.db.userRepository.save(
        new User({
          email: `erased-staff-temp-${suffix}@test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.VOLUNTEER,
          isActive: false,
          personId: erasedPerson.id,
        }),
      );
      await fastify.db.userRepository.update(
        { id: erasedUser.id },
        { email: erasedEmailFor(erasedUser.id) },
      );
      const staffComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: erasedVolunteer.id,
          userId: userIds.coordinator,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          communicationType: CommunicationType.STATUS_UPDATE,
        }),
      );
      try {
        expect(
          (
            await inject(
              "PATCH",
              `/communication/${staffComm.id}`,
              "coordinator",
              { contactMethod: ContactMethodType.EMAIL },
            )
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await inject(
              "DELETE",
              `/communication/${staffComm.id}`,
              "coordinator",
            )
          ).statusCode,
        ).toBe(200);
      } finally {
        await fastify.db.communicationRepository.delete({
          volunteerId: erasedVolunteer.id,
        });
        await fastify.db.volunteerRepository.delete({ id: erasedVolunteer.id });
        await fastify.db.dealRepository.delete({ id: erasedDeal.id });
        await fastify.db.userRepository.delete({ id: erasedUser.id });
        await fastify.db.personRepository.delete({ id: erasedPerson.id });
      }
    });

    it("keeps email bodies, email metadata, email notes, and planned reminders staff-only for NGO callers", async () => {
      const tomorrow = berlinDateOf(new Date(Date.now() + 24 * 60 * 60 * 1000));
      const matchedEmailComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: volunteers.matched.id,
          opportunityId: opportunities.homeMatch.id,
          userId: userIds.coordinator,
          contactType: ContactType.TEXT_EMAIL,
          contactMethod: ContactMethodType.EMAIL,
          note: "Coordinator's private email note",
        }),
      );
      await fastify.db.emailMessageRepository.save(
        new EmailMessage({
          communicationId: matchedEmailComm.id,
          direction: "sent",
          messageId: `<ngo-sec-${suffix}@need4deed.org>`,
          subject: "Internal coordinator email subject",
          text: "Private email body",
          fromAddress: "notify@need4deed.org",
          toAddresses: [volunteerPersons.matched.email!],
          ccAddresses: [],
          mailbox: "notify@need4deed.org",
          sentAt: new Date(),
        }),
      );
      const matchedPlannedComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: volunteers.matched.id,
          opportunityId: opportunities.homeMatch.id,
          userId: userIds.coordinator,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          remindOn: tomorrow,
        }),
      );
      const ownedLoggedComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: volunteers.owned.id,
          agentId: agents.home.id,
          userId: userIds.home,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
        }),
      );
      const ownedPlannedComm = await fastify.db.communicationRepository.save(
        new Communication({
          volunteerId: volunteers.owned.id,
          agentId: agents.home.id,
          userId: userIds.home,
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          remindOn: tomorrow,
        }),
      );

      try {
        expect(
          (
            await inject(
              "GET",
              `/communication/${matchedEmailComm.id}/email`,
              "home",
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "GET",
              `/communication/${matchedEmailComm.id}/email`,
              "coordinator",
            )
          ).statusCode,
        ).toBe(200);

        const ngoMatchedList = await inject(
          "GET",
          `/volunteer/${volunteers.matched.id}/communication`,
          "home",
        );
        expect(ngoMatchedList.statusCode, ngoMatchedList.body).toBe(200);
        const ngoMatchedRows = ngoMatchedList.json().data as {
          id: number;
          email?: unknown;
          note?: unknown;
          remindOn?: string | null;
        }[];
        const ngoEmailRow = ngoMatchedRows.find(
          (c) => c.id === matchedEmailComm.id,
        );
        expect(ngoEmailRow).toBeDefined();
        expect(ngoEmailRow?.email).toBeUndefined();
        expect(ngoEmailRow?.note).toBeUndefined();
        expect(ngoMatchedRows.map((c) => c.id)).not.toContain(
          matchedPlannedComm.id,
        );

        const coordMatchedList = await inject(
          "GET",
          `/volunteer/${volunteers.matched.id}/communication`,
          "coordinator",
        );
        expect(coordMatchedList.statusCode, coordMatchedList.body).toBe(200);
        const coordRows = coordMatchedList.json().data as {
          id: number;
          email?: { subject: string; direction: string };
          note?: string;
        }[];
        expect(
          coordRows.find((c) => c.id === matchedEmailComm.id)?.email,
        ).toEqual({
          subject: "Internal coordinator email subject",
          direction: "sent",
        });
        expect(coordRows.find((c) => c.id === matchedEmailComm.id)?.note).toBe(
          "Coordinator's private email note",
        );
        expect(coordRows.map((c) => c.id)).toContain(matchedPlannedComm.id);

        const ngoOwnedList = await inject(
          "GET",
          `/volunteer/${volunteers.owned.id}/communication`,
          "home",
        );
        expect(ngoOwnedList.statusCode, ngoOwnedList.body).toBe(200);
        expect(
          (ngoOwnedList.json().data as { id: number }[]).map((c) => c.id),
        ).not.toContain(ownedPlannedComm.id);

        expect(
          (
            await inject(
              "POST",
              `/volunteer/${volunteers.owned.id}/communication`,
              "home",
              {
                contactType: ContactType.CALL,
                contactMethod: ContactMethodType.PHONE,
                date: new Date().toISOString(),
                remindOn: tomorrow,
              },
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "PATCH",
              `/communication/${ownedLoggedComm.id}`,
              "home",
              { remindOn: tomorrow },
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "POST",
              `/volunteer/${volunteers.owned.id}/email`,
              "home",
              { subject: "NGO email", text: "Blocked" },
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "PATCH",
              `/communication/${ownedPlannedComm.id}`,
              "home",
              { contactMethod: ContactMethodType.EMAIL },
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "DELETE",
              `/communication/${ownedPlannedComm.id}`,
              "home",
            )
          ).statusCode,
        ).toBe(404);
      } finally {
        await fastify.db.communicationRepository.delete({
          id: In([
            matchedEmailComm.id,
            matchedPlannedComm.id,
            ownedLoggedComm.id,
            ownedPlannedComm.id,
          ]),
        });
      }
    });
  });

  describe("volunteer activity log", () => {
    it.each(["owned", "matched", "active", "past"] as VolunteerKey[])(
      "lets an active NGO read GET /volunteer/:id/activity-log for %s volunteer",
      async (key) => {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers[key].id}/activity-log`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
        expect(
          (res.json().data as { detail: string }[]).map((e) => e.detail),
        ).toContain(`Seeded audit for ${key} ${suffix}`);
      },
    );

    it("filters out other NGOs' match, link, and owner entries from GET /volunteer/:id/activity-log for matched NGOs", async () => {
      const res = await inject(
        "GET",
        `/volunteer/${volunteers.matched.id}/activity-log`,
        "home",
      );
      expect(res.statusCode, res.body).toBe(200);
      const details = (res.json().data as { detail: string }[]).map(
        (e) => e.detail,
      );
      expect(details).toContain(`Seeded audit for matched ${suffix}`);
      expect(details).toContain(
        `Linked to opportunity "${opportunities.homeMatch.title}" as opp-matched.`,
      );
      expect(details).not.toContain(
        `Linked to opportunity "${opportunities.otherSearching.title}" as opp-pending.`,
      );
      expect(details).not.toContain(
        `Connected to ${agents.other.title} (id:${agents.other.id}).`,
      );
      expect(details).not.toContain(
        `Owner changed from need4deed to ${agents.other.title} (id:${agents.other.id}).`,
      );
    });

    it("filters opportunity activity-log entries by opportunityId even when titles collide or change", async () => {
      const sameTitleEntry = await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers.matched.id,
          opportunityId: opportunities.otherSearching.id,
          type: "opportunity_status_changed",
          detail: `Opportunity "${opportunities.homeMatch.title}" status changed from opp-pending to opp-matched.`,
          occurredAt: new Date(),
        }),
      );
      const renamedOwnEntry = await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers.matched.id,
          opportunityId: opportunities.homeMatch.id,
          type: "opportunity_status_changed",
          detail:
            'Opportunity "Old Title Before Rename" status changed from opp-pending to opp-active.',
          occurredAt: new Date(),
        }),
      );
      const nullOppIdEntry = await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers.matched.id,
          opportunityId: null,
          type: "opportunity_status_changed",
          detail: `Opportunity "${opportunities.homeMatch.title}" status changed to opp-active.`,
          occurredAt: new Date(),
        }),
      );
      try {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers.matched.id}/activity-log`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
        const details = (res.json().data as { detail: string }[]).map(
          (e) => e.detail,
        );
        expect(details).toContain(renamedOwnEntry.detail);
        expect(details).not.toContain(sameTitleEntry.detail);
        expect(details).not.toContain(nullOppIdEntry.detail);
      } finally {
        await fastify.db.volunteerAuditLogRepository.delete({
          id: In([sameTitleEntry.id, renamedOwnEntry.id, nullOppIdEntry.id]),
        });
      }
    });

    it("shows null-opportunityId activity-log entries to the owner NGO while hiding them from matched NGOs and still hiding other NGOs' live opportunity entries", async () => {
      const otherMatchedOnOwned =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            volunteerId: volunteers.owned.id,
            opportunityId: opportunities.otherSearching.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          }),
        );
      const nullBackfillEntry =
        await fastify.db.volunteerAuditLogRepository.save(
          new VolunteerAuditLog({
            volunteerId: volunteers.owned.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Opportunity "Unresolved Backfill Opp ${suffix}" status changed to opp-past.`,
            occurredAt: new Date(),
          }),
        );
      const nullDeletedOppMatchEntry =
        await fastify.db.volunteerAuditLogRepository.save(
          new VolunteerAuditLog({
            volunteerId: volunteers.owned.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Removed from opportunity "Deleted Historical Opp ${suffix}" (was opp-past).`,
            match: {
              kind: "removed",
              opportunityId: 999999999,
              opportunityTitle: `Deleted Historical Opp ${suffix}`,
              from: OpportunityVolunteerStatusType.PAST,
            },
            occurredAt: new Date(),
          }),
        );
      const nullWithLiveOtherMatchEntry =
        await fastify.db.volunteerAuditLogRepository.save(
          new VolunteerAuditLog({
            volunteerId: volunteers.owned.id,
            opportunityId: null,
            type: "opportunity_status_changed",
            detail: `Opportunity "${opportunities.otherSearching.title}" status changed from opp-pending to opp-matched (match-only ${suffix}).`,
            match: {
              kind: "status-changed",
              opportunityId: opportunities.otherSearching.id,
              opportunityTitle: opportunities.otherSearching.title,
              from: OpportunityVolunteerStatusType.PENDING,
              to: OpportunityVolunteerStatusType.MATCHED,
            },
            occurredAt: new Date(),
          }),
        );
      const ownOppEntry = await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers.owned.id,
          opportunityId: opportunities.homeMatch.id,
          type: "opportunity_status_changed",
          detail: `Opportunity "${opportunities.homeMatch.title}" status changed to opp-active (${suffix}).`,
          occurredAt: new Date(),
        }),
      );
      const otherOppEntry = await fastify.db.volunteerAuditLogRepository.save(
        new VolunteerAuditLog({
          volunteerId: volunteers.owned.id,
          opportunityId: opportunities.otherSearching.id,
          type: "opportunity_status_changed",
          detail: `Opportunity "${opportunities.otherSearching.title}" status changed to opp-active (${suffix}).`,
          occurredAt: new Date(),
        }),
      );
      try {
        const ownerRes = await inject(
          "GET",
          `/volunteer/${volunteers.owned.id}/activity-log`,
          "home",
        );
        expect(ownerRes.statusCode, ownerRes.body).toBe(200);
        const ownerDetails = (ownerRes.json().data as { detail: string }[]).map(
          (e) => e.detail,
        );
        expect(ownerDetails).toContain(nullBackfillEntry.detail);
        expect(ownerDetails).toContain(nullDeletedOppMatchEntry.detail);
        expect(ownerDetails).toContain(ownOppEntry.detail);
        expect(ownerDetails).not.toContain(otherOppEntry.detail);
        expect(ownerDetails).not.toContain(nullWithLiveOtherMatchEntry.detail);

        const matchedRes = await inject(
          "GET",
          `/volunteer/${volunteers.owned.id}/activity-log`,
          "other",
        );
        expect(matchedRes.statusCode, matchedRes.body).toBe(200);
        const matchedDetails = (
          matchedRes.json().data as { detail: string }[]
        ).map((e) => e.detail);
        expect(matchedDetails).toContain(otherOppEntry.detail);
        expect(matchedDetails).toContain(nullWithLiveOtherMatchEntry.detail);
        expect(matchedDetails).not.toContain(nullBackfillEntry.detail);
        expect(matchedDetails).not.toContain(nullDeletedOppMatchEntry.detail);
        expect(matchedDetails).not.toContain(ownOppEntry.detail);
      } finally {
        await fastify.db.volunteerAuditLogRepository.delete({
          id: In([
            nullBackfillEntry.id,
            nullDeletedOppMatchEntry.id,
            nullWithLiveOtherMatchEntry.id,
            ownOppEntry.id,
            otherOppEntry.id,
          ]),
        });
        await fastify.db.volunteerAuditLogRepository.delete({
          volunteerId: volunteers.owned.id,
          opportunityId: opportunities.otherSearching.id,
        });
        await fastify.db.opportunityVolunteerRepository.delete({
          id: otherMatchedOnOwned.id,
        });
      }
    });

    it("matches the trailing agent id in agent_linked/agent_unlinked details when an agent title contains (id:N)", async () => {
      const spoofedOtherEntry =
        await fastify.db.volunteerAuditLogRepository.save(
          new VolunteerAuditLog({
            volunteerId: volunteers.matched.id,
            type: "agent_linked",
            detail: `Connected to Other NGO (id:${agents.home.id}) (id:${agents.other.id}).`,
            occurredAt: new Date(),
          }),
        );
      const ownWithParensEntry =
        await fastify.db.volunteerAuditLogRepository.save(
          new VolunteerAuditLog({
            volunteerId: volunteers.matched.id,
            type: "agent_unlinked",
            detail: `Disconnected from Home NGO (id:${agents.other.id}) (id:${agents.home.id}).`,
            occurredAt: new Date(),
          }),
        );
      try {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers.matched.id}/activity-log`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
        const details = (res.json().data as { detail: string }[]).map(
          (e) => e.detail,
        );
        expect(details).toContain(ownWithParensEntry.detail);
        expect(details).not.toContain(spoofedOtherEntry.detail);
      } finally {
        await fastify.db.volunteerAuditLogRepository.delete({
          id: In([spoofedOtherEntry.id, ownWithParensEntry.id]),
        });
      }
    });

    it("rejects GET /volunteer/:id/activity-log for pending, stranger, other-NGO, and inactive-NGO callers", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.pending.id}/activity-log`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.stranger.id}/activity-log`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/activity-log`,
            "home",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/activity-log`,
            "other",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.dormantOwned.id}/activity-log`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
    });

    it("preserves staff and volunteer-self access on GET /volunteer/:id/activity-log", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/activity-log`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.owned.id}/activity-log`,
            "coordinator",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/activity-log`,
            "volunteerSelf",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/activity-log`,
            "volunteerOther",
          )
        ).statusCode,
      ).toBe(404);
    });
  });

  describe("match hours PATCH and DELETE /activity-log/:id", () => {
    it("lets an active NGO update and delete hours on their own opportunity matches", async () => {
      const matchedLog = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: matches.matched!.id,
          date: new Date("2026-10-10"),
          hours: 2,
        }),
      );
      const dormantLog = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: matches.dormantOwned!.id,
          date: new Date("2026-10-10"),
          hours: 2,
        }),
      );

      const patched = await inject(
        "PATCH",
        `/activity-log/${matchedLog.id}`,
        "home",
        { hours: 4 },
      );
      expect(patched.statusCode, patched.body).toBe(200);
      expect(patched.json().data.hours).toBe(4);

      const otherPatch = await inject(
        "PATCH",
        `/activity-log/${matchedLog.id}`,
        "other",
        { hours: 5 },
      );
      expect(otherPatch.statusCode).toBe(404);
      expect(otherPatch.json().message).toBe(
        `Activity log entry id:${matchedLog.id} not found`,
      );
      expect(
        (
          await inject(
            "PATCH",
            `/activity-log/${matchedLog.id}`,
            "volunteerSelf",
            { hours: 5 },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/activity-log/${dormantLog.id}`, "dormant", {
            hours: 5,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/activity-log/${dormantLog.id}`, "dormant"))
          .statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/activity-log/${matchedLog.id}`, "other"))
          .statusCode,
      ).toBe(404);
      expect(
        (await inject("DELETE", `/activity-log/${matchedLog.id}`, "home"))
          .statusCode,
      ).toBe(200);

      const pendingLog = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: matches.pending!.id,
          date: new Date("2026-10-10"),
          hours: 1,
        }),
      );
      try {
        expect(
          (
            await inject(
              "POST",
              `/opportunity-volunteer/${matches.pending!.id}/activity-log`,
              "home",
              { date: "2026-10-10", hours: 1 },
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "POST",
              `/opportunity-volunteer/${matches.dormantOwned!.id}/activity-log`,
              "dormant",
              { date: "2026-10-10", hours: 1 },
            )
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await inject("PATCH", `/activity-log/${pendingLog.id}`, "home", {
              hours: 2,
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (await inject("DELETE", `/activity-log/${pendingLog.id}`, "home"))
            .statusCode,
        ).toBe(403);
        expect(
          (
            await inject(
              "PATCH",
              `/activity-log/${pendingLog.id}`,
              "coordinator",
              { hours: 2 },
            )
          ).statusCode,
        ).toBe(200);
      } finally {
        await fastify.db.activityLogRepository.delete({ id: pendingLog.id });
      }
    });
  });

  describe("PATCH and DELETE /volunteer/:id", () => {
    it("lets an active NGO edit profile and contact details of its own volunteer only", async () => {
      const res = await inject(
        "PATCH",
        `/volunteer/${volunteers.owned.id}?language=en`,
        "home",
        {
          infoAbout: `Updated by own NGO ${suffix}`,
          person: {
            id: volunteerPersons.owned.id,
            firstName: `Edited${suffix}`,
            email: volunteerPersons.owned.email,
            phone: "+491701234567",
          },
        },
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.infoAbout).toBe(`Updated by own NGO ${suffix}`);
      expect(res.json().data.person.firstName).toBe(`Edited${suffix}`);

      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.owned.id}`, "home", {
            ownerAgentId: agents.other.id,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.owned.id}`, "home", {
            leadFromChanges: [{ action: "add", optionId: 1 }],
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.matched.id}`, "home", {
            infoAbout: "nope",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.active.id}`, "home", {
            infoAbout: "nope",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.past.id}`, "home", {
            infoAbout: "nope",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject("PATCH", `/volunteer/${volunteers.pending.id}`, "home", {
            infoAbout: "nope",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.otherOwned.id}`,
            "home",
            { infoAbout: "nope" },
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.dormantOwned.id}`,
            "dormant",
            { infoAbout: "nope" },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (await inject("DELETE", `/volunteer/${volunteers.owned.id}`, "home"))
          .statusCode,
      ).toBe(403);
    });

    it("preserves staff and volunteer-self behavior on PATCH /volunteer/:id", async () => {
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.matched.id}`,
            "coordinator",
            { infoAbout: "coord edit" },
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.owned.id}`,
            "coordinator",
            { infoAbout: "hidden" },
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.matched.id}`,
            "volunteerSelf",
            { infoAbout: "self edit" },
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.owned.id}`,
            "volunteerSelf",
            { infoAbout: "other" },
          )
        ).statusCode,
      ).toBe(404);
    });
  });

  describe("GET /volunteer/:id/recommended-opportunities", () => {
    beforeAll(async () => {
      await fastify.db.volunteerRepository.update(
        { id: In([volunteers.owned.id, volunteers.active.id]) },
        { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
      );
    });

    it.each(["owned", "matched", "active", "past"] as VolunteerKey[])(
      "returns only the NGO's own opportunities for %s volunteer",
      async (key) => {
        const res = await inject(
          "GET",
          `/volunteer/${volunteers[key].id}/recommended-opportunities?limit=10`,
          "home",
        );
        expect(res.statusCode, res.body).toBe(200);
        const ids = (res.json().data as { id: number | string }[]).map((o) =>
          Number(o.id),
        );
        expect(ids).toContain(opportunities.homeSearching.id);
        expect(ids).not.toContain(opportunities.otherSearching.id);
      },
    );

    it("rejects pending, stranger, other-NGO, inactive-NGO, and volunteer callers", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.pending.id}/recommended-opportunities`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.stranger.id}/recommended-opportunities`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/recommended-opportunities`,
            "home",
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.dormantOwned.id}/recommended-opportunities`,
            "dormant",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.matched.id}/recommended-opportunities`,
            "volunteerSelf",
          )
        ).statusCode,
      ).toBe(403);
    });

    it("keeps cross-NGO recommendations for coordinators", async () => {
      const res = await inject(
        "GET",
        `/volunteer/${volunteers.matched.id}/recommended-opportunities?limit=${RECOMMENDED_MATCHES_MAX_LIMIT}`,
        "coordinator",
      );
      expect(res.statusCode, res.body).toBe(200);
      const ids = (res.json().data as { id: number | string }[]).map((o) =>
        Number(o.id),
      );
      expect(ids).toContain(opportunities.homeSearching.id);
      expect(ids).toContain(opportunities.otherSearching.id);
    });

    it("scopes non-owned matched recommendations to only the matched NGO for a multi-NGO caller without a group", async () => {
      const multiPerson = await fastify.db.personRepository.save(
        new Person({
          firstName: "MultiNoGroup",
          lastName: `Rec${suffix}`,
          email: `multi-no-group-rec-${suffix}@test.need4deed.org`,
        }),
      );
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: agents.home.id,
          personId: multiPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: agents.other.id,
          personId: multiPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const multiUser = await fastify.db.userRepository.save(
        new User({
          email: `multi-no-group-rec-${suffix}@test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: multiPerson.id,
        }),
      );
      try {
        const multiCookie = await login(multiUser.email);
        const res = await fastify.inject({
          method: "GET",
          url: `/volunteer/${volunteers.matched.id}/recommended-opportunities?limit=${RECOMMENDED_MATCHES_MAX_LIMIT}`,
          cookies: { [accessCookieName]: multiCookie },
        });
        expect(res.statusCode, res.body).toBe(200);
        const ids = (res.json().data as { id: number | string }[]).map((o) =>
          Number(o.id),
        );
        expect(ids).toContain(opportunities.homeSearching.id);
        expect(ids).not.toContain(opportunities.otherSearching.id);
      } finally {
        await fastify.db.agentPersonRepository.delete({
          personId: multiPerson.id,
        });
        await fastify.db.userRepository.delete({ id: multiUser.id });
        await fastify.db.personRepository.delete({ id: multiPerson.id });
      }
    });
  });

  describe("Träger and mixed NGO + Träger callers", () => {
    let org: Organization | undefined;
    let pureTraegerCookie: string;
    let mixedTraegerCookie: string;
    let matchLog: ActivityLog | undefined;
    const extraPersonIds: number[] = [];

    const injectCookie = (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      cookie: string,
      payload?: object,
    ) =>
      fastify.inject({
        method,
        url,
        cookies: { [accessCookieName]: cookie },
        ...(payload ? { payload } : {}),
      });

    beforeAll(async () => {
      org = await fastify.db.organizationRepository.save(
        new Organization({ title: `Profile Sections Org ${suffix}` }),
      );
      await fastify.db.agentRepository.update(
        { id: In([agents.home.id, agents.other.id]) },
        { organizationId: org.id },
      );

      const passwordHash = await hashPassword(PASSWORD);
      const createTraegerLogin = async (label: string, directHome: boolean) => {
        const person = await fastify.db.personRepository.save(
          new Person({
            firstName: label,
            lastName: `Sec${suffix}`,
            email: `${label}-${suffix}@test.need4deed.org`,
          }),
        );
        extraPersonIds.push(person.id);
        await fastify.db.organizationPersonRepository.save(
          new OrganizationPerson({
            organizationId: org.id,
            personId: person.id,
            role: AgentRoleType.MANAGER,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
        if (directHome) {
          await fastify.db.agentPersonRepository.save(
            new AgentPerson({
              agentId: agents.home.id,
              personId: person.id,
              role: AgentRoleType.MANAGER,
              status: AgentMembershipStatus.ACTIVE,
            }),
          );
        }
        const email = `${label}-${suffix}@test.need4deed.org`;
        await fastify.db.userRepository.save(
          new User({
            email,
            password: passwordHash,
            role: UserRole.AGENT,
            isActive: true,
            personId: person.id,
          }),
        );
        const loginRes = await fastify.inject({
          method: "POST",
          url: "/auth/login",
          payload: { email, password: PASSWORD },
        });
        expect(loginRes.statusCode, loginRes.body).toBe(200);
        return loginRes.cookies.find((c) => c.name === accessCookieName)!.value;
      };

      pureTraegerCookie = await createTraegerLogin("puretraeger", false);
      mixedTraegerCookie = await createTraegerLogin("mixedtraeger", true);
      matchLog = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: matches.matched!.id,
          date: new Date("2026-08-01"),
          hours: 1.5,
        }),
      );
    });

    afterAll(async () => {
      if (matchLog) {
        await fastify.db.activityLogRepository.delete({ id: matchLog.id });
      }
      if (org) {
        await fastify.db.agentRepository.update(
          { id: In([agents.home.id, agents.other.id]) },
          { organizationId: null },
        );
        await fastify.db.organizationPersonRepository.delete({
          organizationId: org.id,
        });
      }
      if (extraPersonIds.length) {
        await fastify.db.agentPersonRepository.delete({
          personId: In(extraPersonIds),
        });
        await fastify.db.userRepository.delete({
          personId: In(extraPersonIds),
        });
        await fastify.db.personRepository.delete({ id: In(extraPersonIds) });
      }
      if (org) {
        await fastify.db.organizationRepository.delete({ id: org.id });
      }
    });

    it("denies pure Träger access to volunteer sections, edits, and match hour writes", async () => {
      const validUrl = encodeURIComponent(mockDocumentUrl);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/doc`,
            pureTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/doc/download?url=${validUrl}`,
            pureTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/communication`,
            pureTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "POST",
            `/volunteer/${volunteers.owned.id}/communication`,
            pureTraegerCookie,
            {
              contactType: ContactType.CALL,
              contactMethod: ContactMethodType.PHONE,
              communicationType: CommunicationType.STATUS_UPDATE,
              date: new Date().toISOString(),
            },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "PATCH",
            `/communication/${ownedCoordComm.id}`,
            pureTraegerCookie,
            { contactType: ContactType.TRIED_CALL },
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/activity-log`,
            pureTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/recommended-opportunities`,
            pureTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "PATCH",
            `/volunteer/${volunteers.owned.id}`,
            pureTraegerCookie,
            { infoAbout: "Träger cannot edit" },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "PATCH",
            `/activity-log/${matchLog!.id}`,
            pureTraegerCookie,
            { hours: 2 },
          )
        ).statusCode,
      ).toBe(404);
    });

    it("scopes mixed NGO + Träger callers to their direct NGO and denies Träger-only NGOs", async () => {
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.owned.id}/doc`,
            mixedTraegerCookie,
          )
        ).statusCode,
      ).toBe(200);
      const recRes = await injectCookie(
        "GET",
        `/volunteer/${volunteers.owned.id}/recommended-opportunities?limit=10`,
        mixedTraegerCookie,
      );
      expect(recRes.statusCode, recRes.body).toBe(200);
      const recIds = (recRes.json().data as { id: number | string }[]).map(
        (o) => Number(o.id),
      );
      expect(recIds).toContain(opportunities.homeSearching.id);
      expect(recIds).not.toContain(opportunities.otherSearching.id);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/doc`,
            mixedTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/communication`,
            mixedTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/activity-log`,
            mixedTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/recommended-opportunities`,
            mixedTraegerCookie,
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "PATCH",
            `/volunteer/${volunteers.otherOwned.id}`,
            mixedTraegerCookie,
            { infoAbout: "Cannot edit Träger-only NGO volunteer" },
          )
        ).statusCode,
      ).toBe(403);
    });
  });

  describe("same-group sibling NGO write isolation", () => {
    let groupOrg: Organization | undefined;
    let group: VolunteerGroup | undefined;
    let siblingManagerCookie: string;
    const groupPersonIds: number[] = [];

    const injectCookie = (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      cookie: string,
      payload?: object,
    ) =>
      fastify.inject({
        method,
        url,
        cookies: { [accessCookieName]: cookie },
        ...(payload ? { payload } : {}),
      });

    beforeAll(async () => {
      groupOrg = await fastify.db.organizationRepository.save(
        new Organization({ title: `Profile Sections Group Org ${suffix}` }),
      );
      await fastify.db.agentRepository.update(
        { id: In([agents.home.id, agents.other.id]) },
        { organizationId: groupOrg.id },
      );
      group = await fastify.db.volunteerGroupRepository.save(
        new VolunteerGroup({
          title: `Profile Sections Group ${suffix}`,
          organizationId: groupOrg.id,
        }),
      );

      const managerPerson = await fastify.db.personRepository.save(
        new Person({
          firstName: "GroupMgr",
          lastName: `Sec${suffix}`,
          email: `groupmgr-${suffix}@test.need4deed.org`,
        }),
      );
      groupPersonIds.push(managerPerson.id);
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: agents.home.id,
          personId: managerPerson.id,
          role: AgentRoleType.MANAGER,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
      const email = `groupmgr-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: managerPerson.id,
        }),
      );
      const loginRes = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      expect(loginRes.statusCode, loginRes.body).toBe(200);
      siblingManagerCookie = loginRes.cookies.find(
        (c) => c.name === accessCookieName,
      )!.value;
    });

    afterAll(async () => {
      if (group) {
        await fastify.db.volunteerGroupRepository.delete({ id: group.id });
      }
      if (groupOrg) {
        await fastify.db.agentRepository.update(
          { id: In([agents.home.id, agents.other.id]) },
          { organizationId: null },
        );
      }
      if (groupPersonIds.length) {
        await fastify.db.agentPersonRepository.delete({
          personId: In(groupPersonIds),
        });
        await fastify.db.userRepository.delete({
          personId: In(groupPersonIds),
        });
        await fastify.db.personRepository.delete({ id: In(groupPersonIds) });
      }
      if (groupOrg) {
        await fastify.db.organizationRepository.delete({ id: groupOrg.id });
      }
    });

    it("denies a same-group non-manager writes on a sibling NGO's volunteer while preserving group reads and manager writes", async () => {
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/doc`,
            "home",
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/doc/upload-meta?mimeType=application/pdf&originalName=test.pdf&type=${DocumentType.CGC}`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "DELETE",
            `/volunteer/${volunteers.otherOwned.id}/doc`,
            "home",
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await inject(
            "POST",
            `/volunteer/${volunteers.otherOwned.id}/communication`,
            "home",
            {
              contactType: ContactType.CALL,
              contactMethod: ContactMethodType.PHONE,
              communicationType: CommunicationType.STATUS_UPDATE,
              date: new Date().toISOString(),
            },
          )
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await injectCookie(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/doc/upload-meta?mimeType=application/pdf&originalName=test.pdf&type=${DocumentType.CGC}`,
            siblingManagerCookie,
          )
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await inject(
            "PATCH",
            `/volunteer/${volunteers.otherOwned.id}`,
            "home",
            { infoAbout: "non-manager sibling edit" },
          )
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await injectCookie(
            "PATCH",
            `/volunteer/${volunteers.otherOwned.id}`,
            siblingManagerCookie,
            { infoAbout: `manager sibling edit ${suffix}` },
          )
        ).statusCode,
      ).toBe(200);

      const siblingMatch = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers.otherOwned.id,
          opportunityId: opportunities.otherSearching.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );
      const siblingLog = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: siblingMatch.id,
          date: new Date("2026-10-10"),
          hours: 2,
        }),
      );
      try {
        expect(
          (
            await inject(
              "POST",
              `/opportunity-volunteer/${siblingMatch.id}/activity-log`,
              "home",
              { date: "2026-10-10", hours: 1 },
            )
          ).statusCode,
        ).toBe(404);
        const mgrPost = await injectCookie(
          "POST",
          `/opportunity-volunteer/${siblingMatch.id}/activity-log`,
          siblingManagerCookie,
          { date: "2026-10-10", hours: 1 },
        );
        expect(mgrPost.statusCode, mgrPost.body).toBe(201);
        await fastify.db.activityLogRepository.delete({
          id: mgrPost.json().data.id,
        });
        expect(
          (
            await inject("PATCH", `/activity-log/${siblingLog.id}`, "home", {
              hours: 5,
            })
          ).statusCode,
        ).toBe(404);
        expect(
          (await inject("DELETE", `/activity-log/${siblingLog.id}`, "home"))
            .statusCode,
        ).toBe(404);
        expect(
          (
            await injectCookie(
              "PATCH",
              `/activity-log/${siblingLog.id}`,
              siblingManagerCookie,
              { hours: 3 },
            )
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await injectCookie(
              "DELETE",
              `/activity-log/${siblingLog.id}`,
              siblingManagerCookie,
            )
          ).statusCode,
        ).toBe(200);
      } finally {
        await fastify.db.activityLogRepository.delete({ id: siblingLog.id });
        await fastify.db.opportunityVolunteerRepository.delete({
          id: siblingMatch.id,
        });
      }
    });

    it("falls through to matched recommendations when a group-sibling owner is inactive and includes outside direct NGOs for active group owners", async () => {
      const postcode = await firstSeeded(fastify.db.postcodeRepository);
      const outsideAgent = await fastify.db.agentRepository.save(
        new Agent({
          title: `Outside Active NGO ${suffix}`,
          engagementStatus: AgentEngagementStatusType.ACTIVE,
        }),
      );
      const outsideDeal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
      );
      const outsideOpp = await fastify.db.opportunityRepository.save(
        new Opportunity({
          title: `Outside Searching ${suffix}`,
          type: OpportunityType.REGULAR,
          status: OpportunityStatusType.SEARCHING,
          agentId: outsideAgent.id,
          dealId: outsideDeal.id,
        }),
      );
      const dualPerson = await fastify.db.personRepository.save(
        new Person({
          firstName: "GroupOutside",
          lastName: `Rec${suffix}`,
          email: `group-outside-rec-${suffix}@test.need4deed.org`,
        }),
      );
      await fastify.db.agentPersonRepository.save([
        new AgentPerson({
          agentId: agents.home.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
        new AgentPerson({
          agentId: outsideAgent.id,
          personId: dualPerson.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      ]);
      const dualUser = await fastify.db.userRepository.save(
        new User({
          email: `group-outside-rec-${suffix}@test.need4deed.org`,
          password: await hashPassword(PASSWORD),
          role: UserRole.AGENT,
          isActive: true,
          personId: dualPerson.id,
        }),
      );
      const dualLogin = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: dualUser.email, password: PASSWORD },
      });
      const dualCookie = dualLogin.cookies.find(
        (c) => c.name === accessCookieName,
      )!.value;

      await fastify.db.agentRepository.update(
        { id: agents.dormant.id },
        { organizationId: groupOrg!.id },
      );
      await fastify.db.volunteerRepository.update(
        { id: In([volunteers.dormantOwned.id, volunteers.otherOwned.id]) },
        { statusEngagement: VolunteerStateEngagementType.AVAILABLE },
      );

      let matchedDormant: OpportunityVolunteer | undefined;
      try {
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.dormantOwned.id}/recommended-opportunities?limit=10`,
              "home",
            )
          ).statusCode,
        ).toBe(403);

        matchedDormant = await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            volunteerId: volunteers.dormantOwned.id,
            opportunityId: opportunities.homeMatch.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          }),
        );
        const matchedRecRes = await inject(
          "GET",
          `/volunteer/${volunteers.dormantOwned.id}/recommended-opportunities?limit=${RECOMMENDED_MATCHES_MAX_LIMIT}`,
          "home",
        );
        expect(matchedRecRes.statusCode, matchedRecRes.body).toBe(200);
        const matchedRecIds = (
          matchedRecRes.json().data as { id: number | string }[]
        ).map((o) => Number(o.id));
        expect(matchedRecIds).toContain(opportunities.homeSearching.id);

        const directOwnerRecRes = await injectCookie(
          "GET",
          `/volunteer/${volunteers.owned.id}/recommended-opportunities?limit=${RECOMMENDED_MATCHES_MAX_LIMIT}`,
          dualCookie,
        );
        expect(directOwnerRecRes.statusCode, directOwnerRecRes.body).toBe(200);
        const directOwnerRecIds = (
          directOwnerRecRes.json().data as { id: number | string }[]
        ).map((o) => Number(o.id));
        expect(directOwnerRecIds).toContain(opportunities.homeSearching.id);
        expect(directOwnerRecIds).toContain(outsideOpp.id);

        const siblingOwnerRecRes = await injectCookie(
          "GET",
          `/volunteer/${volunteers.otherOwned.id}/recommended-opportunities?limit=${RECOMMENDED_MATCHES_MAX_LIMIT}`,
          dualCookie,
        );
        expect(siblingOwnerRecRes.statusCode, siblingOwnerRecRes.body).toBe(
          200,
        );
        const siblingOwnerRecIds = (
          siblingOwnerRecRes.json().data as { id: number | string }[]
        ).map((o) => Number(o.id));
        expect(siblingOwnerRecIds).toContain(opportunities.homeSearching.id);
        expect(siblingOwnerRecIds).not.toContain(outsideOpp.id);
      } finally {
        if (matchedDormant) {
          await fastify.db.opportunityVolunteerRepository.delete({
            id: matchedDormant.id,
          });
        }
        await fastify.db.agentRepository.update(
          { id: agents.dormant.id },
          { organizationId: null },
        );
        await fastify.db.agentPersonRepository.delete({
          personId: dualPerson.id,
        });
        await fastify.db.userRepository.delete({ id: dualUser.id });
        await fastify.db.personRepository.delete({ id: dualPerson.id });
        await fastify.db.opportunityRepository.delete({ id: outsideOpp.id });
        await fastify.db.dealRepository.delete({ id: outsideDeal.id });
        await fastify.db.agentRepository.delete({ id: outsideAgent.id });
      }
    });
  });

  describe("PAST match on another NGO's owned volunteer", () => {
    it("allows read-only section access while keeping profile, opportunity-linked, writes, and other callers at 404", async () => {
      const pastOnOtherOwned =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            volunteerId: volunteers.otherOwned.id,
            opportunityId: opportunities.homeMatch.id,
            status: OpportunityVolunteerStatusType.PAST,
          }),
        );
      const dormantPastOnOtherOwned =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            volunteerId: volunteers.otherOwned.id,
            opportunityId: opportunities.dormantMatch.id,
            status: OpportunityVolunteerStatusType.PAST,
          }),
        );
      const otherOwnedMatch =
        await fastify.db.opportunityVolunteerRepository.save(
          new OpportunityVolunteer({
            volunteerId: volunteers.otherOwned.id,
            opportunityId: opportunities.otherSearching.id,
            status: OpportunityVolunteerStatusType.MATCHED,
          }),
        );
      try {
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.otherOwned.id}`,
              "home",
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.otherOwned.id}/opportunity-linked`,
              "home",
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.otherOwned.id}/commute?opportunity=${opportunities.homeMatch.id}`,
              "home",
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.otherOwned.id}/recommended-opportunities`,
              "home",
            )
          ).statusCode,
        ).toBe(404);

        const sectionPaths = [
          "doc",
          "communication",
          "activity-log",
          "appreciation",
        ];
        for (const path of sectionPaths) {
          const res = await inject(
            "GET",
            `/volunteer/${volunteers.otherOwned.id}/${path}`,
            "home",
          );
          expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
        }

        expect(
          (
            await inject(
              "PATCH",
              `/volunteer/${volunteers.otherOwned.id}`,
              "home",
              { infoAbout: "blocked" },
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "POST",
              `/volunteer/${volunteers.otherOwned.id}/communication`,
              "home",
              {
                contactType: ContactType.CALL,
                contactMethod: ContactMethodType.PHONE,
                date: new Date().toISOString(),
              },
            )
          ).statusCode,
        ).toBe(404);
        expect(
          (
            await inject(
              "DELETE",
              `/volunteer/${volunteers.otherOwned.id}/doc`,
              "home",
            )
          ).statusCode,
        ).toBe(404);

        expect(
          (
            await inject(
              "GET",
              `/volunteer/${volunteers.otherOwned.id}`,
              "dormant",
            )
          ).statusCode,
        ).toBe(404);
        for (const path of sectionPaths) {
          expect(
            (
              await inject(
                "GET",
                `/volunteer/${volunteers.otherOwned.id}/${path}`,
                "dormant",
              )
            ).statusCode,
            `dormant ${path}`,
          ).toBe(404);
          expect(
            (
              await inject(
                "GET",
                `/volunteer/${volunteers.otherOwned.id}/${path}`,
                "coordinator",
              )
            ).statusCode,
            `coordinator hidden ${path}`,
          ).toBe(404);
          expect(
            (await inject("GET", `/volunteer/999999999/${path}`, "coordinator"))
              .statusCode,
            `coordinator missing ${path}`,
          ).toBe(404);
          expect(
            (
              await inject(
                "GET",
                `/volunteer/${volunteers.owned.id}/${path}`,
                "other",
              )
            ).statusCode,
            `unmatched ngo ${path}`,
          ).toBe(404);
        }
        for (const path of [
          "doc",
          "communication",
          "activity-log",
          "appreciation",
        ]) {
          expect(
            (
              await inject(
                "GET",
                `/volunteer/${volunteers.otherOwned.id}/${path}`,
                "volunteerOther",
              )
            ).statusCode,
            `other volunteer ${path}`,
          ).toBe(404);
        }
      } finally {
        await fastify.db.opportunityVolunteerRepository.delete({
          id: In([
            pastOnOtherOwned.id,
            dormantPastOnOtherOwned.id,
            otherOwnedMatch.id,
          ]),
        });
      }
    });
  });
});
