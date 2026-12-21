import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiOpportunityAuditLogGet,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { getVolunteerClones } from "../../../server/utils/data/get-volunteer-clones";
import {
  need4deedCc,
  need4deedPrivacy,
} from "../../../services/notify/need4deed-cc";
import { ensureNeed4deedAgent } from "../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

type Caller = "admin" | "coordinator" | "member" | "hidden";
type VolunteerKey = "hidden" | "platform" | "need4deedOwned";

describe("NGO-owned volunteers hidden from staff in accounts and notifications (be#1487)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const phone = `+49 30 ${suffix}`;

  let need4deedAgentId: number;
  let ngo: Agent;
  let opportunity: Opportunity;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const volunteerUsers = {} as Record<VolunteerKey, User>;
  const cookies = {} as Record<Caller, string>;
  const persons: Person[] = [];
  let memberVolunteer: Volunteer;
  const deals: Deal[] = [];

  const as = (
    caller: Caller,
    method: "GET" | "PATCH",
    url: string,
    payload?: object,
  ) =>
    fastify.inject({
      method,
      url,
      cookies: { [accessCookieName]: cookies[caller] },
      ...(payload ? { payload } : {}),
    });

  const login = async (email: string) => {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return res.cookies.find((c) => c.name === accessCookieName)
      ?.value as string;
  };

  beforeAll(async () => {
    need4deedAgentId = await ensureNeed4deedAgent();
    fastify = await createServer();
    await fastify.ready();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const pwHash = await hashPassword(PASSWORD);

    ngo = await fastify.db.agentRepository.save(
      new Agent({ title: `Hidden Accounts NGO ${suffix}` }),
    );
    const opportunityDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
    );
    deals.push(opportunityDeal);
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Hidden Accounts Opportunity ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.ACTIVE,
        agentId: ngo.id,
        dealId: opportunityDeal.id,
      }),
    );

    const owners: Record<VolunteerKey, number | null> = {
      hidden: ngo.id,
      platform: null,
      need4deedOwned: need4deedAgentId,
    };
    for (const [key, ownerAgentId] of Object.entries(owners) as [
      VolunteerKey,
      number | null,
    ][]) {
      const person = await fastify.db.personRepository.save(
        new Person({
          firstName: `Account ${key}`,
          lastName: `${suffix}`,
          phone,
        }),
      );
      persons.push(person);
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      deals.push(deal);
      volunteers[key] = await fastify.db.volunteerRepository.save(
        new Volunteer({ dealId: deal.id, personId: person.id, ownerAgentId }),
      );
      volunteerUsers[key] = await fastify.db.userRepository.save(
        new User({
          email: `hidden-accounts-${key}-${suffix}@test.need4deed.org`,
          password: pwHash,
          role: UserRole.VOLUNTEER,
          isActive: true,
          personId: person.id,
        }),
      );
    }
    cookies.hidden = await login(volunteerUsers.hidden.email);

    const staff: [Caller, UserRole][] = [
      ["admin", UserRole.ADMIN],
      ["coordinator", UserRole.COORDINATOR],
      ["member", UserRole.AGENT],
    ];
    for (const [caller, role] of staff) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Staff", lastName: `${caller}${suffix}` }),
      );
      persons.push(person);
      const email = `hidden-accounts-${caller}-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role,
          isActive: true,
          personId: person.id,
        }),
      );
      if (caller === "member") {
        const memberDeal = await fastify.db.dealRepository.save(
          new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
        );
        deals.push(memberDeal);
        memberVolunteer = await fastify.db.volunteerRepository.save(
          new Volunteer({
            dealId: memberDeal.id,
            personId: person.id,
            ownerAgentId: ngo.id,
          }),
        );
        await fastify.db.agentPersonRepository.save(
          new AgentPerson({
            agentId: ngo.id,
            personId: person.id,
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
      }
      cookies[caller] = await login(email);
    }

    await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        volunteerId: volunteers.hidden.id,
        opportunityId: opportunity.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
    );
  });

  afterAll(async () => {
    const volunteerIds = [
      ...Object.values(volunteers).map(({ id }) => id),
      memberVolunteer.id,
    ];
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    const personIds = persons.map(({ id }) => id);
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({ id: ngo.id });
    await fastify.close();
  });

  describe("person routes", () => {
    it("leaves hidden persons out of the admin's person list", async () => {
      const res = await as("admin", "GET", "/person");
      expect(res.statusCode).toBe(200);
      const ids = (res.json().data as { id: number }[]).map(({ id }) => id);
      expect(ids).not.toContain(volunteers.hidden.personId);
      expect(ids).toContain(volunteers.platform.personId);
      expect(ids).toContain(volunteers.need4deedOwned.personId);
    });

    it("404s a hidden person to an admin but not to the person themselves", async () => {
      const url = `/person/${volunteers.hidden.personId}`;
      expect((await as("admin", "GET", url)).statusCode).toBe(404);
      expect((await as("hidden", "GET", url)).statusCode).toBe(200);
      expect(
        (await as("admin", "GET", `/person/${volunteers.platform.personId}`))
          .statusCode,
      ).toBe(200);
    });

    it("keeps showing an NGO member whose volunteer profile their NGO owns", async () => {
      const res = await as("admin", "GET", "/person");
      const ids = (res.json().data as { id: number }[]).map(({ id }) => id);
      expect(ids).toContain(memberVolunteer.personId);
      expect(
        (await as("admin", "GET", `/person/${memberVolunteer.personId}`))
          .statusCode,
      ).toBe(200);
    });

    it("404s an admin's edit of a hidden person", async () => {
      const res = await as(
        "admin",
        "PATCH",
        `/person/${volunteers.hidden.personId}`,
        {
          firstName: "Renamed",
        },
      );
      expect(res.statusCode).toBe(404);
    });
  });

  describe("user routes", () => {
    it("leaves hidden volunteers' accounts out of the staff user list", async () => {
      for (const caller of ["admin", "coordinator"] as Caller[]) {
        const res = await as(
          caller,
          "GET",
          `/user?role=${UserRole.VOLUNTEER}&search=hidden-accounts-&limit=120`,
        );
        expect(res.statusCode).toBe(200);
        const ids = (res.json().data as { id: number }[]).map(({ id }) => id);
        expect(ids).not.toContain(volunteerUsers.hidden.id);
        expect(ids).toContain(volunteerUsers.platform.id);
        expect(ids).toContain(volunteerUsers.need4deedOwned.id);
      }
    });

    it("404s a hidden volunteer's account to an admin but not to its owner", async () => {
      const url = `/user/${volunteerUsers.hidden.id}`;
      expect((await as("admin", "GET", url)).statusCode).toBe(404);
      expect((await as("hidden", "GET", url)).statusCode).toBe(200);
    });
  });

  describe("notifications", () => {
    it("leaves hidden volunteers out of clone ids", async () => {
      const clones = await getVolunteerClones({ id: -1, phone });
      expect(clones).not.toContain(volunteers.hidden.id);
      expect(clones).toEqual(
        expect.arrayContaining([
          volunteers.platform.id,
          volunteers.need4deedOwned.id,
        ]),
      );
    });

    it("CCs need4deed only for need4deed's volunteers", async () => {
      const mailbox = "volunteer@test.need4deed.org";
      expect(await need4deedCc(volunteers.hidden, mailbox)).toBeUndefined();
      expect(await need4deedCc(volunteers.platform, mailbox)).toBe(mailbox);
      expect(await need4deedPrivacy(volunteers.hidden, mailbox)).toEqual({
        redactReport: true,
      });
      expect(await need4deedPrivacy(volunteers.platform, mailbox)).toEqual({
        cc: mailbox,
      });
      expect(await need4deedCc(volunteers.need4deedOwned, mailbox)).toBe(
        mailbox,
      );
    });
  });

  describe("opportunity audit log", () => {
    const entries = async (caller: Caller) => {
      const res = await as(
        caller,
        "GET",
        `/opportunity/${opportunity.id}/audit-log`,
      );
      expect(res.statusCode).toBe(200);
      return res.json().data as ApiOpportunityAuditLogGet[];
    };
    const details = async (caller: Caller) =>
      (await entries(caller)).map(({ detail }) => detail);
    const matchVolunteerIds = async (caller: Caller) =>
      (await entries(caller))
        .filter(({ match }) => match)
        .map(({ match }) => match?.volunteerId);

    it("replaces a hidden volunteer's id for staff, not for the NGO", async () => {
      const label = `Volunteer #${volunteers.hidden.id}`;
      const staff = await details("coordinator");
      expect(staff.some((detail) => detail.includes(label))).toBe(false);
      expect(
        staff.some((detail) => detail.startsWith("A volunteer of another NGO")),
      ).toBe(true);
      expect(
        (await details("member")).some((detail) => detail.includes(label)),
      ).toBe(true);
    });

    it("leaves a hidden volunteer's id out of the match for staff, not for the NGO", async () => {
      const staff = await matchVolunteerIds("coordinator");
      expect(staff).not.toContain(volunteers.hidden.id);
      expect(staff).toContain(undefined);
      expect(await matchVolunteerIds("member")).toContain(volunteers.hidden.id);
    });
  });
});
