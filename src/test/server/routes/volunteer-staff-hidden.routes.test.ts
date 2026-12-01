import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AppreciationStatusType,
  ContactMethodType,
  ContactType,
  EntityTableName,
  EventN4DType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateAppreciationType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Comment from "../../../data/entity/comment.entity";
import Communication from "../../../data/entity/communication.entity";
import Deal from "../../../data/entity/deal.entity";
import EventN4DRegistration from "../../../data/entity/event/event-n4d-registration.entity";
import EventN4D from "../../../data/entity/event/event.entity";
import Address from "../../../data/entity/location/address.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import CommentPerson from "../../../data/entity/m2m/comment-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import OpportunityFeedback from "../../../data/entity/opportunity/opportunity-feedback.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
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

    it("lists the whole need4deed pool when staff filter by need4deed's NGO", async () => {
      expect(
        (
          await listOurs(
            `filter[ownerAgent]=${need4deedAgentId}&filter[search]=${searchTerm}`,
            "admin",
          )
        ).sort(),
      ).toEqual(["linkedToNgo", "ownedByNeed4deed", "platform"].sort());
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

    it("404s an owner PATCH that changes nothing", async () => {
      const res = await patch("admin", { ownerAgentId: ngo.id });
      expect(res.statusCode).toBe(404);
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

  describe("rows that belong to a hidden volunteer", () => {
    let staffUser: User;
    let opportunity: Opportunity;
    let match: OpportunityVolunteer;
    let event: EventN4D;
    const ids = {} as Record<
      | "hiddenComment"
      | "platformComment"
      | "appreciation"
      | "activityLog"
      | "communication"
      | "registration",
      number
    >;

    const call = (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      as: Caller = "admin",
      payload?: object,
    ) =>
      fastify.inject({
        method,
        url,
        payload,
        cookies: { [accessCookieName]: cookies[as] },
      });

    beforeAll(async () => {
      const manager = fastify.db.volunteerRepository.manager;
      staffUser = await fastify.db.userRepository.findOneByOrFail({
        email: `staff-hidden-admin-${suffix}@test.need4deed.org`,
      });
      const language = await fastify.db.languageRepository.findOneByOrFail({
        isoCode: "de",
      });
      const comment = (volunteerId: number) =>
        manager.save(
          new Comment({
            text: `Staff hidden note ${suffix}`,
            entityType: EntityTableName.VOLUNTEER,
            entityId: volunteerId,
            userId: staffUser.id,
            languageId: language.id,
          }),
        );
      ids.hiddenComment = (await comment(volunteers.ownedByNgo.id)).id;
      ids.platformComment = (await comment(volunteers.platform.id)).id;
      ids.appreciation = (
        await manager.save(
          new Appreciation({
            title: VolunteerStateAppreciationType.T_SHIRT,
            status: AppreciationStatusType.PENDING,
            volunteerId: volunteers.ownedByNgo.id,
          }),
        )
      ).id;
      opportunity = await fastify.db.opportunityRepository.save(
        new Opportunity({
          title: `Staff hidden opportunity ${suffix}`,
          type: OpportunityType.REGULAR,
          agentId: ngo.id,
        }),
      );
      match = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          opportunityId: opportunity.id,
          volunteerId: volunteers.ownedByNgo.id,
          status: OpportunityVolunteerStatusType.MATCHED,
        }),
      );
      ids.activityLog = (
        await fastify.db.activityLogRepository.save(
          new ActivityLog({
            opportunityVolunteerId: match.id,
            date: new Date(),
            hours: 2,
          }),
        )
      ).id;
      ids.communication = (
        await manager.save(
          new Communication({
            contactType: ContactType.CALL,
            contactMethod: ContactMethodType.PHONE,
            date: new Date(),
            volunteerId: volunteers.ownedByNgo.id,
            userId: staffUser.id,
          }),
        )
      ).id;
      event = await fastify.db.eventRepository.save(
        new EventN4D({
          isActive: true,
          date: new Date(),
          type: EventN4DType.PARTY,
          address: "Elsenstraße 87, Berlin",
          languageId: language.id,
        }),
      );
      ids.registration = (
        await fastify.db.eventN4DRegistrationRepository.save(
          new EventN4DRegistration({
            eventId: event.id,
            fullName: "Staff Hidden",
            email: `staff-hidden-reg-${suffix}@test.need4deed.org`,
            numberOfPeople: 1,
            volunteerId: volunteers.ownedByNgo.id,
          }),
        )
      ).id;
    });

    afterAll(async () => {
      const manager = fastify.db.volunteerRepository.manager;
      await manager.delete(Comment, {
        id: In([ids.hiddenComment, ids.platformComment]),
      });
      await manager.delete(Communication, { id: ids.communication });
      await fastify.db.eventN4DRegistrationRepository.delete({
        eventId: event.id,
      });
      await fastify.db.eventRepository.delete({ id: event.id });
      await fastify.db.opportunityVolunteerRepository.delete({
        opportunityId: opportunity.id,
      });
      await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    });

    it.each<Caller>(["coordinator", "admin"])(
      "leaves the hidden volunteer's comments out for %s",
      async (as) => {
        const listed = async (volunteerId: number) =>
          (
            (
              await call(
                "GET",
                `/comment?entityType=volunteer&entityId=${volunteerId}`,
                as,
              )
            ).json().data as { id: number }[]
          ).map(({ id }) => id);
        expect(await listed(volunteers.ownedByNgo.id)).toEqual([]);
        expect(await listed(volunteers.platform.id)).toContain(
          ids.platformComment,
        );
        expect(
          (await call("GET", `/comment/${ids.hiddenComment}`, as)).statusCode,
        ).toBe(404);
        expect(
          (await call("GET", `/comment/${ids.platformComment}`, as)).statusCode,
        ).toBe(200);
      },
    );

    it("404s marking a tagged note on the hidden volunteer as read", async () => {
      const tags =
        fastify.db.commentRepository.manager.getRepository(CommentPerson);
      await tags.save(
        new CommentPerson({
          commentId: ids.hiddenComment,
          personId: staffUser.personId!,
        }),
      );
      try {
        const res = await call(
          "PATCH",
          `/comment/${ids.hiddenComment}/read`,
          "admin",
        );
        expect(res.statusCode).toBe(404);
        expect(res.body).not.toContain("Staff hidden note");
        expect(
          (
            await tags.findOneByOrFail({
              commentId: ids.hiddenComment,
              personId: staffUser.personId!,
            })
          ).readAt ?? null,
        ).toBeNull();
      } finally {
        await tags.delete({ commentId: ids.hiddenComment });
      }
    });

    it("leaves the hidden volunteer out of the staff member's own activity", async () => {
      const res = await call("GET", "/user/me/activity?limit=100", "admin");
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(`${searchTerm} platform`);
      expect(res.body).not.toContain(`${searchTerm} ownedByNgo`);
    });

    it("404s writing comments on the hidden volunteer", async () => {
      const created = await call("POST", "/comment", "coordinator", {
        text: "note",
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteers.ownedByNgo.id,
      });
      expect([created.statusCode, created.json().message]).toEqual([
        404,
        `Volunteer (id:${volunteers.ownedByNgo.id}) not found.`,
      ]);
      expect(
        (
          await call("PATCH", `/comment/${ids.hiddenComment}`, "admin", {
            text: "edited",
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await call("DELETE", `/comment/${ids.hiddenComment}`)).statusCode,
      ).toBe(404);
    });

    it("never moves a comment, and 404s moving an appreciation onto the hidden volunteer", async () => {
      const moved = await call(
        "PATCH",
        `/comment/${ids.platformComment}`,
        "admin",
        {
          entityType: EntityTableName.VOLUNTEER,
          entityId: volunteers.ownedByNgo.id,
        },
      );
      expect(moved.statusCode).toBe(200);
      expect(
        (
          await fastify.db.commentRepository.findOneByOrFail({
            id: ids.platformComment,
          })
        ).entityId,
      ).toBe(volunteers.platform.id);

      const appreciation = await fastify.db.appreciationRepository.save(
        new Appreciation({
          title: VolunteerStateAppreciationType.TOTE_BAG,
          status: AppreciationStatusType.PENDING,
          volunteerId: volunteers.platform.id,
        }),
      );
      try {
        const res = await call(
          "PATCH",
          `/appreciation/${appreciation.id}`,
          "admin",
          { volunteerId: volunteers.ownedByNgo.id },
        );
        expect(res.statusCode).toBe(404);
        expect(
          (
            await fastify.db.appreciationRepository.findOneByOrFail({
              id: appreciation.id,
            })
          ).volunteerId,
        ).toBe(volunteers.platform.id);
      } finally {
        await fastify.db.appreciationRepository.delete({ id: appreciation.id });
      }
    });

    it("404s the hidden volunteer's appreciation, activity log and communication rows", async () => {
      const responses = [
        await call("PATCH", `/appreciation/${ids.appreciation}`, "admin", {
          status: AppreciationStatusType.RECEIVED,
        }),
        await call("DELETE", `/appreciation/${ids.appreciation}`),
        await call("PATCH", `/activity-log/${ids.activityLog}`, "admin", {
          hours: 3,
        }),
        await call("DELETE", `/activity-log/${ids.activityLog}`),
        await call("DELETE", `/communication/${ids.communication}`),
        await call("GET", `/opportunity-volunteer/${match.id}/activity-log`),
        await call(
          "POST",
          `/opportunity-volunteer/${match.id}/activity-log`,
          "admin",
          { date: "2026-11-01", hours: 1 },
        ),
      ];
      expect(
        responses.map((res) => [res.statusCode, res.json().message]),
      ).toEqual(
        responses.map(() => [
          404,
          `Volunteer (id:${volunteers.ownedByNgo.id}) not found.`,
        ]),
      );
      expect(
        await fastify.db.activityLogRepository.countBy({
          opportunityVolunteerId: match.id,
        }),
      ).toBe(1);
    });

    it("404s creating, changing or removing the hidden volunteer's matches", async () => {
      const responses = [
        await call("POST", "/opportunity-volunteer", "coordinator", {
          opportunityId: opportunity.id,
          volunteerId: volunteers.ownedByNgo.id,
          status: OpportunityVolunteerStatusType.PENDING,
        }),
        await call("PATCH", `/opportunity-volunteer/${match.id}`, "admin", {
          status: OpportunityVolunteerStatusType.ACTIVE,
        }),
        await call("DELETE", `/opportunity-volunteer/${match.id}`),
      ];
      expect(
        responses.map((res) => [res.statusCode, res.json().message]),
      ).toEqual(
        responses.map(() => [
          404,
          `Volunteer (id:${volunteers.ownedByNgo.id}) not found.`,
        ]),
      );
      expect(
        (
          await fastify.db.opportunityVolunteerRepository.findOneByOrFail({
            id: match.id,
          })
        ).status,
      ).toBe(OpportunityVolunteerStatusType.MATCHED);
    });

    const isMasked = (name: string) =>
      !name.includes(searchTerm) && /^[a-z]\*\*\*( [a-z]\*\*\*)*$/.test(name);

    it.each<Caller>(["coordinator", "admin"])(
      "masks the hidden volunteer in match lists for %s, keeping the row",
      async (as) => {
        const forOpportunity = (
          await call(
            "GET",
            `/opportunity/${opportunity.id}/volunteer-linked`,
            as,
          )
        ).json().data as { volunteerId: number; name: string }[];
        const forAgent = (
          await call("GET", `/agent/${ngo.id}/volunteer-linked`, as)
        ).json().data as { volunteerId: number; name: string }[];
        for (const rows of [forOpportunity, forAgent]) {
          const row = rows.find(
            ({ volunteerId }) => volunteerId === volunteers.ownedByNgo.id,
          );
          expect(row && isMasked(row.name)).toBe(true);
        }

        const opportunities = (
          await call("GET", `/agent/${ngo.id}/opportunity-linked`, as)
        ).json().data as {
          id: number;
          volunteers: { volunteerId: number; name: string }[];
        }[];
        const linked = opportunities
          .find(({ id }) => id === opportunity.id)
          ?.volunteers.find(
            ({ volunteerId }) => volunteerId === volunteers.ownedByNgo.id,
          );
        expect(linked && isMasked(linked.name)).toBe(true);

        const listed = (
          await call(
            "GET",
            `/opportunity?limit=100&filter[search]=${encodeURIComponent(`Staff hidden opportunity ${suffix}`)}`,
            as,
          )
        ).json().data as { id: number; volunteerNames: string[] }[];
        const names = listed.find(
          ({ id }) => id === opportunity.id,
        )?.volunteerNames;
        expect(names).toHaveLength(1);
        expect(isMasked(names![0])).toBe(true);
      },
    );

    it("keeps the volunteer's name in the NGO's own match list", async () => {
      const rows = (
        await call(
          "GET",
          `/opportunity/${opportunity.id}/volunteer-linked`,
          "ngo",
        )
      ).json().data as { volunteerId: number; name: string }[];
      expect(
        rows.find(({ volunteerId }) => volunteerId === volunteers.ownedByNgo.id)
          ?.name,
      ).toContain(searchTerm);
    });

    it("masks the hidden volunteer's feedback for staff", async () => {
      const volunteerUser = await fastify.db.userRepository.save(
        new User({
          email: `staff-hidden-owned-${suffix}@test.need4deed.org`,
          password: "",
          role: UserRole.VOLUNTEER,
          isActive: true,
          personId: volunteers.ownedByNgo.personId,
        }),
      );
      const feedback = await fastify.db.opportunityFeedbackRepository.save(
        new OpportunityFeedback({
          opportunityId: opportunity.id,
          authorUserId: volunteerUser.id,
          text: `Great place ${suffix}`,
        }),
      );
      try {
        const rows = (
          await call("GET", `/opportunity/${opportunity.id}/feedback`, "admin")
        ).json().data as { id: number; text: string }[];
        const entry = rows.find(({ id }) => id === feedback.id);
        expect(entry).toBeDefined();
        expect(JSON.stringify(entry)).not.toContain(searchTerm);
        expect(entry!.text).not.toContain(`Great place`);
      } finally {
        await fastify.db.opportunityFeedbackRepository.delete({
          id: feedback.id,
        });
        await fastify.db.userRepository.delete({ id: volunteerUser.id });
      }
    });

    it("drops the hidden volunteer's id from event registrations", async () => {
      const res = await call("GET", `/event/${event.id}/registrations`);
      expect(res.statusCode).toBe(200);
      const registration = (
        res.json().data.registrations as {
          id: number;
          volunteerId: number | null;
        }[]
      ).find(({ id }) => id === ids.registration);
      expect(registration?.volunteerId).toBeNull();
    });
  });

  it.each<Caller>(["ngo", "admin"])(
    "won't let %s give another NGO need4deed's website",
    async (as) => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${ngo.id}`,
        payload: { website: "https://www.need4deed.org/de" },
        cookies: { [accessCookieName]: cookies[as] },
      });
      expect(res.statusCode).toBe(400);
      expect(
        (await fastify.db.agentRepository.findOneByOrFail({ id: ngo.id }))
          .website ?? null,
      ).toBeNull();
    },
  );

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
