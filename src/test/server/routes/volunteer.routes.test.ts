import { FastifyInstance } from "fastify";
import {
  AgentRoleType,
  EntityTableName,
  OpportunityMatchStatusType,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  SortOrder,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Comment from "../../../data/entity/comment.entity";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import CommentPerson from "../../../data/entity/m2m/comment-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import PostBookmark from "../../../data/entity/m2m/post-bookmark";
import PostReaction from "../../../data/entity/m2m/post-reaction";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import Post from "../../../data/entity/post.entity";
import Testimonial from "../../../data/entity/testimonial.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

function getCookie(
  cookies: { name: string; value: string }[],
  name: string,
): string {
  const cookie = cookies.find((c) => c.name === name)?.value;
  if (!cookie) {
    throw new Error(`Cookie ${name} not found in response`);
  }
  return cookie;
}

describe("DELETE /volunteer/:id", () => {
  let fastify: FastifyInstance;

  let deal: Deal;
  let volunteerPerson: Person;
  let volunteer: Volunteer;
  let comment: Comment;
  let opportunityDeal: Deal;
  let opportunity: Opportunity;
  let opportunityVolunteer: OpportunityVolunteer;
  let agentPerson: Person;
  let coordinatorPerson: Person;
  let agentCookie: string;
  let coordinatorCookie: string;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const language = await firstSeeded(fastify.db.languageRepository);

    deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Volunteer" }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: volunteerPerson.id }),
    );

    opportunityDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
    );
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Test Opportunity (vol delete) ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.NEW,
        dealId: opportunityDeal.id,
      }),
    );
    opportunityVolunteer = await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
    );
    // Set explicitly so the "before" state for the recompute assertion below
    // doesn't depend on what OpportunityVolunteerSubscriber computed on insert.
    await fastify.db.opportunityRepository.update(
      { id: opportunity.id },
      { statusMatch: OpportunityMatchStatusType.MATCHED },
    );

    agentPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Agent" }),
    );
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );

    const pwHash = await hashPassword(PASSWORD);
    const coordinatorUser = await fastify.db.userRepository.save(
      new User({
        email: `coordinator-vol-del-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `agent-vol-del-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.AGENT,
        isActive: true,
        personId: agentPerson.id,
      }),
    );

    comment = await fastify.db.commentRepository.save(
      new Comment({
        text: "Test comment",
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteer.id,
        languageId: language.id,
        userId: coordinatorUser.id,
      }),
    );

    const login = async (email: string): Promise<string> => {
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      return getCookie(res.cookies, accessCookieName);
    };

    agentCookie = await login(`agent-vol-del-${suffix}@test.need4deed.org`);
    coordinatorCookie = await login(
      `coordinator-vol-del-${suffix}@test.need4deed.org`,
    );
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: agentPerson.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: agentPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    // volunteer/deal/comment/opportunityVolunteer are deleted by the
    // DELETE /volunteer/:id call itself in the tests below; these are
    // best-effort in case a test fails before reaching that point.
    await fastify.db.opportunityVolunteerRepository.delete({
      id: opportunityVolunteer.id,
    });
    await fastify.db.commentRepository.delete({ id: comment.id });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: deal.id });
    await fastify.db.personRepository.delete({ id: volunteerPerson.id });
    await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    await fastify.db.dealRepository.delete({ id: opportunityDeal.id });
    await fastify.close();
  });

  it("403s when a non-coordinator tries to delete a volunteer", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: agentCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("404s for a nonexistent volunteer", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/999999999`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it("lets a coordinator delete a volunteer, cascading its deal, comments, and match link", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);

    expect(
      await fastify.db.volunteerRepository.findOneBy({ id: volunteer.id }),
    ).toBeNull();
    expect(
      await fastify.db.dealRepository.findOneBy({ id: deal.id }),
    ).toBeNull();
    expect(
      await fastify.db.commentRepository.findOneBy({ id: comment.id }),
    ).toBeNull();
    expect(
      await fastify.db.opportunityVolunteerRepository.findOneBy({
        id: opportunityVolunteer.id,
      }),
    ).toBeNull();

    // The underlying Person row survives (be#727: anonymized in place, not
    // hard-deleted — see the dedicated describe block below for the full
    // erasure assertions), but its PII is gone and its login is deactivated.
    const survivingPerson = await fastify.db.personRepository.findOneBy({
      id: volunteerPerson.id,
    });
    expect(survivingPerson).not.toBeNull();
    expect(survivingPerson?.firstName).toBe("[deleted]");
    expect(survivingPerson?.lastName).toBeNull();

    // The linked opportunity's match status is recomputed now that the
    // match link is gone — confirming the deleted OpportunityVolunteer's
    // cascade (which bypasses its own @AfterRemove hook) doesn't leave the
    // opportunity stuck at MATCHED.
    const survivingOpportunity =
      await fastify.db.opportunityRepository.findOneBy({
        id: opportunity.id,
      });
    expect(survivingOpportunity).not.toBeNull();
    expect(survivingOpportunity?.statusMatch).toBe(
      OpportunityMatchStatusType.NEEDS_REMATCH,
    );
  });
});

describe("GET /volunteer", () => {
  let fastify: FastifyInstance;
  let coordinatorPerson: Person;
  let volunteerPerson: Person;
  let volunteer: Volunteer;
  let deal: Deal;
  let address: Address;
  let postcode: Postcode;
  let unrelatedPerson: Person;
  let coordinatorCookie: string;
  let unrelatedAgentCookie: string;
  let volunteerUserCookie: string;

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const lastName = `MapPin-${suffix}`;
  const numericSuffix = randomNumericSuffix();
  const phone = `+49 30 ${numericSuffix}`;
  let LAT: number;
  let LON: number;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const postcodeRepository = getRepository(dataSource, Postcode);
    postcode = await postcodeRepository.findOneByOrFail({ value: "10115" });
    LAT = postcode.latitude as number;
    LON = postcode.longitude as number;

    const addressRepository = getRepository(dataSource, Address);
    address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );

    volunteerPerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Test",
        lastName,
        phone,
        addressId: address.id,
      }),
    );

    deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: volunteerPerson.id }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    unrelatedPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Unrelated" }),
    );
    const pwHash = await hashPassword(PASSWORD);
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-vol-list-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    // an NGO user without memberships sees the pool only masked
    await fastify.db.userRepository.save(
      new User({
        email: `unrelated-user-vol-list-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.AGENT,
        isActive: true,
        personId: unrelatedPerson.id,
      }),
    );

    await fastify.db.userRepository.save(
      new User({
        email: `volunteer-vol-list-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: volunteerPerson.id,
      }),
    );

    const login = async (email: string): Promise<string> => {
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      return getCookie(res.cookies, accessCookieName);
    };
    coordinatorCookie = await login(
      `coordinator-vol-list-${suffix}@test.need4deed.org`,
    );
    unrelatedAgentCookie = await login(
      `unrelated-user-vol-list-${suffix}@test.need4deed.org`,
    );
    volunteerUserCookie = await login(
      `volunteer-vol-list-${suffix}@test.need4deed.org`,
    );
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.userRepository.delete({ personId: unrelatedPerson.id });
    await fastify.db.userRepository.delete({ personId: volunteerPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: unrelatedPerson.id });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: deal.id });
    await fastify.db.personRepository.delete({ id: volunteerPerson.id });
    await getRepository(dataSource, Address).delete({ id: address.id });
    await fastify.close();
  });

  it("serializes postcode coordinates as numeric lat/lon through the actual response schema", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(lastName)}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].lat).toBe(LAT);
    expect(body.data[0].lon).toBe(LON);
    expect(typeof body.data[0].lat).toBe("number");
    expect(typeof body.data[0].lon).toBe("number");
  });

  it("serializes statusTypes in the list and single responses", async () => {
    await fastify.db.volunteerRepository.update(volunteer.id, {
      statusTypes: [OpportunityType.ACCOMPANYING, OpportunityType.REGULAR],
    });

    const list = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(lastName)}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    const single = await fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });

    const expected = [OpportunityType.ACCOMPANYING, OpportunityType.REGULAR];
    expect(list.json().data[0].statusTypes).toEqual(expected);
    expect(single.json().data.statusTypes).toEqual(expected);
  });

  it("saves several types from PATCH and filters by any of them", async () => {
    const patch = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        statusTypes: [OpportunityType.EVENTS, OpportunityType.REGULAR],
      },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().data.statusTypes).toEqual([
      OpportunityType.REGULAR,
      OpportunityType.EVENTS,
    ]);

    const search = `filter[search]=${encodeURIComponent(lastName)}`;
    const list = (type: string) =>
      fastify.inject({
        method: "GET",
        url: `/volunteer?${search}&${type}`,
        cookies: { [accessCookieName]: coordinatorCookie },
      });
    expect((await list("filter[type]=events")).json().data).toHaveLength(1);
    expect(
      (await list("filter[type][]=accompanying&filter[type][]=regular")).json()
        .data,
    ).toHaveLength(1);
    expect((await list("filter[type]=accompanying")).json().data).toHaveLength(
      0,
    );
  });

  it("returns null lat/lon for listType=table, which doesn't load the postcode relation", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?listType=table&filter[search]=${encodeURIComponent(lastName)}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].lat).toBeNull();
    expect(body.data[0].lon).toBeNull();
  });

  it("nulls lat/lon for a caller with no visibility into the volunteer, alongside their masked name", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?limit=120&sortOrder=${SortOrder.NewToOld}`,
      cookies: { [accessCookieName]: unrelatedAgentCookie },
    });
    expect(res.statusCode).toBe(200);

    const row = res
      .json()
      .data.find((v: { id: number }) => v.id === volunteer.id);
    expect(row).toBeDefined();
    expect(row.name).not.toContain(lastName);
    expect(row.lat).toBeNull();
    expect(row.lon).toBeNull();
  });

  it("matches a volunteer by phone (be#972)", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(numericSuffix)}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.map((v: { id: number }) => v.id)).toContain(
      volunteer.id,
    );
  });

  it("matches a volunteer by phone regardless of formatting (be#972)", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(`+49 (30) ${numericSuffix.slice(0, 3)}-${numericSuffix.slice(3)}`)}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.map((v: { id: number }) => v.id)).toContain(
      volunteer.id,
    );
  });

  it("does not let a caller match on a phone masked from them (be#666, be#972)", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(phone.replace(/\s/g, ""))}`,
      cookies: { [accessCookieName]: unrelatedAgentCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().count).toBe(0);
  });

  it("does not let a caller match on PII masked from them (be#666)", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(lastName)}`,
      cookies: { [accessCookieName]: unrelatedAgentCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toHaveLength(0);
    expect(res.json().count).toBe(0);
  });

  it("still lets a masked caller match on PII visible to them (be#666)", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer?filter[search]=${encodeURIComponent(lastName)}`,
      cookies: { [accessCookieName]: volunteerUserCookie },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(volunteer.id);
    expect(body.data[0].name).toContain(lastName);
  });
});

describe("DELETE /volunteer/:id erases the underlying Person (be#727)", () => {
  let fastify: FastifyInstance;
  let postcode: Postcode;
  let address: Address;
  let erasedPerson: Person;
  let erasedUser: User;
  let unrelatedAgentUser: User;
  let deal: Deal;
  let volunteer: Volunteer;
  let agent: Agent;
  let agentPerson: AgentPerson;
  let organization: Organization;
  let post: Post;
  let postReaction: PostReaction;
  let postBookmark: PostBookmark;
  let testimonial: Testimonial;
  let comment: Comment;
  let commentPerson: CommentPerson;
  let coordinatorPerson: Person;
  let coordinatorCookie: string;

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const numericSuffix = randomNumericSuffix();

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const postcodeRepository = getRepository(dataSource, Postcode);
    postcode = await postcodeRepository.save(
      new Postcode({ value: `1${numericSuffix}` }),
    );
    const addressRepository = getRepository(dataSource, Address);
    address = await addressRepository.save(
      new Address({ street: "Original Street 1", postcodeId: postcode.id }),
    );

    erasedPerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Erase",
        lastName: "Me",
        email: `erase-me-${suffix}@test.need4deed.org`,
        phone: "+491234567",
        landline: "+497654321",
        avatarUrl: "https://example.com/avatar.png",
        addressId: address.id,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    erasedUser = await fastify.db.userRepository.save(
      new User({
        email: `volunteer-login-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: erasedPerson.id,
      }),
    );
    // Same Person, a second, unrelated login (User.personId has no
    // uniqueness constraint) — erasing the volunteer profile must not
    // silently deactivate a staff login that has nothing to do with it.
    unrelatedAgentUser = await fastify.db.userRepository.save(
      new User({
        email: `unrelated-agent-login-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.AGENT,
        isActive: true,
        personId: erasedPerson.id,
      }),
    );

    deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: erasedPerson.id }),
    );

    // The same Person also holds two other, unrelated roles — erasure must
    // anonymize their identity everywhere without deleting these records.
    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Test Agent (erasure) ${suffix}` }),
    );
    agentPerson = await getRepository(dataSource, AgentPerson).save(
      new AgentPerson({
        agentId: agent.id,
        personId: erasedPerson.id,
        role: AgentRoleType.MANAGER,
      }),
    );
    organization = await getRepository(dataSource, Organization).save(
      new Organization({
        title: `Test Org (erasure) ${suffix}`,
        personId: erasedPerson.id,
      }),
    );
    post = await getRepository(dataSource, Post).save(
      new Post({
        text: "Hello from a volunteer",
        authorId: erasedPerson.id,
        // Tags the same Person via the post_person join table — distinct
        // from authorship, and from the (unrelated) PostReaction/PostBookmark
        // rows below — so all three post_person/post_reaction/post_bookmark
        // checks get exercised independently.
        taggedPersons: [erasedPerson],
      }),
    );
    postReaction = await getRepository(dataSource, PostReaction).save(
      new PostReaction({
        postId: post.id,
        personId: erasedPerson.id,
        emoji: "👍",
      }),
    );
    postBookmark = await getRepository(dataSource, PostBookmark).save(
      new PostBookmark({ postId: post.id, personId: erasedPerson.id }),
    );
    testimonial = await getRepository(dataSource, Testimonial).save(
      new Testimonial({
        name: "Erase Me (as shown on testimonial)",
        pic: "https://example.com/testimonial-pic.png",
        personId: erasedPerson.id,
      }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "EraseCoordinator" }),
    );
    const coordinatorUser = await fastify.db.userRepository.save(
      new User({
        email: `coordinator-erase-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const language = await firstSeeded(fastify.db.languageRepository);
    // Attached to the Agent, not this Volunteer — a comment scoped to the
    // volunteer profile being deleted is cleaned up by the route's own
    // pre-existing logic before erasePersonPii ever runs, which would
    // cascade-delete this fixture's CommentPerson row too early to exercise
    // the count this test is actually for.
    comment = await fastify.db.commentRepository.save(
      new Comment({
        text: "Tagging the person in an unrelated comment thread",
        entityType: EntityTableName.AGENT,
        entityId: agent.id,
        languageId: language.id,
        userId: coordinatorUser.id,
      }),
    );
    commentPerson = await getRepository(dataSource, CommentPerson).save(
      new CommentPerson({ commentId: comment.id, personId: erasedPerson.id }),
    );

    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-erase-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(login.cookies, accessCookieName);
  });

  afterAll(async () => {
    await getRepository(dataSource, CommentPerson).delete({
      id: commentPerson.id,
    });
    await fastify.db.commentRepository.delete({ id: comment.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await getRepository(dataSource, Testimonial).delete({ id: testimonial.id });
    await getRepository(dataSource, PostReaction).delete({
      id: postReaction.id,
    });
    await getRepository(dataSource, PostBookmark).delete({
      id: postBookmark.id,
    });
    await getRepository(dataSource, Post).delete({ id: post.id });
    await getRepository(dataSource, Organization).delete({
      id: organization.id,
    });
    await getRepository(dataSource, AgentPerson).delete({ id: agentPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.db.userRepository.delete({ id: erasedUser.id });
    await fastify.db.userRepository.delete({ id: unrelatedAgentUser.id });
    // volunteer/deal are deleted by the DELETE call itself in the test below.
    await fastify.db.personRepository.delete({ id: erasedPerson.id });
    await getRepository(dataSource, Address).delete({ id: address.id });
    await getRepository(dataSource, Postcode).delete({ id: postcode.id });
    await fastify.close();
  });

  it("anonymizes the Person's PII, deletes their unshared address, deactivates their login, and warns about other roles", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.message).toContain("anonymized");
    expect(body.message).toContain("agent-membership");
    expect(body.message).toContain("organization contact");
    expect(body.message).toContain("community post");
    expect(body.message).toContain("testimonial");
    expect(body.message).toContain("comment mention");
    expect(body.message).toContain("post tag");
    expect(body.message).toContain("post reaction");
    expect(body.message).toContain("post bookmark");

    const person = await fastify.db.personRepository.findOneBy({
      id: erasedPerson.id,
    });
    expect(person).not.toBeNull();
    expect(person?.firstName).toBe("[deleted]");
    expect(person?.lastName).toBeNull();
    expect(person?.email).toBeNull();
    expect(person?.phone).toBeNull();
    expect(person?.landline).toBeNull();
    expect(person?.avatarUrl).toBeNull();
    expect(person?.addressId).toBeNull();

    // No other entity references this Address row, so it is deleted along
    // with the Person's other PII.
    const deletedAddress = await getRepository(dataSource, Address).findOneBy({
      id: address.id,
    });
    expect(deletedAddress).toBeNull();

    const user = await fastify.db.userRepository.findOneBy({
      id: erasedUser.id,
    });
    expect(user?.isActive).toBe(false);
    // The login email is itself identifying PII — replaced, not just
    // deactivated (it's NOT NULL + unique, so it can't simply be nulled).
    expect(user?.email).not.toBe(
      `volunteer-login-${suffix}@test.need4deed.org`,
    );
    expect(user?.email).toMatch(/^deleted-user-\d+@erased\.need4deed\.org$/);

    // A second, unrelated (non-VOLUNTEER-role) login for the same Person is
    // untouched — erasing the volunteer profile must not silently deactivate
    // a staff login that has nothing to do with it.
    const survivingAgentUser = await fastify.db.userRepository.findOneBy({
      id: unrelatedAgentUser.id,
    });
    expect(survivingAgentUser?.isActive).toBe(true);
    expect(survivingAgentUser?.email).toBe(
      `unrelated-agent-login-${suffix}@test.need4deed.org`,
    );

    // Testimonial survives (not cascade-deleted) but its own denormalized
    // name/pic — independent of Person — are anonymized too, and it's
    // taken off public display.
    const survivingTestimonial = await getRepository(
      dataSource,
      Testimonial,
    ).findOneBy({ id: testimonial.id });
    expect(survivingTestimonial).not.toBeNull();
    expect(survivingTestimonial?.name).toBeNull();
    expect(survivingTestimonial?.pic).toBeNull();
    expect(survivingTestimonial?.isActive).toBe(false);

    // Other roles survive — anonymization, not cascading deletion.
    expect(
      await getRepository(dataSource, AgentPerson).findOneBy({
        id: agentPerson.id,
      }),
    ).not.toBeNull();
    expect(
      await getRepository(dataSource, Organization).findOneBy({
        id: organization.id,
      }),
    ).not.toBeNull();
    expect(
      await getRepository(dataSource, Post).findOneBy({ id: post.id }),
    ).not.toBeNull();
    expect(
      await getRepository(dataSource, CommentPerson).findOneBy({
        id: commentPerson.id,
      }),
    ).not.toBeNull();
    expect(
      await getRepository(dataSource, PostReaction).findOneBy({
        id: postReaction.id,
      }),
    ).not.toBeNull();
    expect(
      await getRepository(dataSource, PostBookmark).findOneBy({
        id: postBookmark.id,
      }),
    ).not.toBeNull();

    // post_person has no dedicated entity/repository (see erase-person-pii's
    // own comment) — checked with the same raw query it counts with.
    const [{ count: postTagCount }] = await dataSource.query(
      "SELECT COUNT(*)::int AS count FROM post_person WHERE post_id = $1 AND person_id = $2",
      [post.id, erasedPerson.id],
    );
    expect(postTagCount).toBe(1);
  });
});

describe("DELETE /volunteer/:id with no linked Person (be#727)", () => {
  let fastify: FastifyInstance;
  let deal: Deal;
  let volunteer: Volunteer;
  let coordinatorPerson: Person;
  let coordinatorCookie: string;

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "NoPersonCoordinator" }),
    );
    const pwHash = await hashPassword(PASSWORD);
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-no-person-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-no-person-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(login.cookies, accessCookieName);
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.close();
  });

  it("deletes cleanly with a plain message and no anonymization note", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().message).toBe(`Volunteer (id:${volunteer.id}) deleted.`);
  });
});

describe("DELETE /volunteer/:id with a shared Address", () => {
  let fastify: FastifyInstance;
  let postcode: Postcode;
  let sharedAddress: Address;
  let agent: Agent;
  let erasedPerson: Person;
  let deal: Deal;
  let volunteer: Volunteer;
  let coordinatorPerson: Person;
  let coordinatorCookie: string;

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const numericSuffix = randomNumericSuffix();

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    postcode = await getRepository(dataSource, Postcode).save(
      new Postcode({ value: `2${numericSuffix}` }),
    );
    sharedAddress = await getRepository(dataSource, Address).save(
      new Address({ street: "Shared Street 1", postcodeId: postcode.id }),
    );
    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Test Agent (shared address) ${suffix}`,
        addressId: sharedAddress.id,
      }),
    );
    erasedPerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Shared",
        lastName: "Address",
        addressId: sharedAddress.id,
      }),
    );
    deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: erasedPerson.id }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "SharedAddressCoordinator" }),
    );
    const pwHash = await hashPassword(PASSWORD);
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-shared-addr-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-shared-addr-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(login.cookies, accessCookieName);
  });

  afterAll(async () => {
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: erasedPerson.id });
    await getRepository(dataSource, Address).delete({ id: sharedAddress.id });
    await getRepository(dataSource, Postcode).delete({ id: postcode.id });
    await fastify.close();
  });

  it("detaches the Person's address without deleting it when an Agent shares it", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
    });
    expect(res.statusCode).toBe(200);

    const person = await fastify.db.personRepository.findOneBy({
      id: erasedPerson.id,
    });
    expect(person?.addressId).toBeNull();

    const survivingAddress = await getRepository(dataSource, Address).findOneBy(
      { id: sharedAddress.id },
    );
    expect(survivingAddress?.street).toBe("Shared Street 1");
  });
});
