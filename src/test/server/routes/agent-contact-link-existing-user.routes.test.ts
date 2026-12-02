import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

describe("linking an existing NGO user through an NGO contact (be#1178)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const mail = (name: string) =>
    `contact-link-${name}-${suffix}@test.need4deed.org`;
  let coordinatorCookie: string;
  let memberCookie: string;
  let agent: Agent;
  const personIds: number[] = [];
  const agentIds: number[] = [];
  const opportunityIds: number[] = [];

  const login = async (email: string) => {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return res.cookies.find((c) => c.name === accessCookieName)!.value;
  };

  const savePerson = async (firstName: string, email?: string) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName, lastName: `${suffix}`, email }),
    );
    personIds.push(person.id);
    return person;
  };

  const saveUser = async (email: string, role: UserRole, person?: Person) =>
    fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person?.id,
        language: "en",
      }),
    );

  const ngoUser = async (name: string) => {
    const person = await savePerson(`NGO user ${name}`, mail(name));
    await saveUser(mail(name), UserRole.AGENT, person);
    return person;
  };

  const placeholderContact = async (name: string) => {
    const person = await savePerson(
      `Contact ${name}`,
      mail(`placeholder-${name}`),
    );
    return fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );
  };

  const editEmail = (
    membershipId: number,
    email: string,
    cookie = coordinatorCookie,
  ) =>
    fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}/contact/${membershipId}`,
      cookies: { [accessCookieName]: cookie },
      payload: { email },
    });

  const membershipsOf = (personId: number) =>
    fastify.db.agentPersonRepository.find({
      where: { agentId: agent.id, personId },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    vi.spyOn(fastify.notify, "emailAgentAccess").mockResolvedValue(undefined);

    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Contact Link NGO ${suffix}` }),
    );
    agentIds.push(agent.id);

    await saveUser(mail("coordinator"), UserRole.COORDINATOR);
    coordinatorCookie = await login(mail("coordinator"));

    const member = await savePerson("Member", mail("member"));
    await saveUser(mail("member"), UserRole.AGENT, member);
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: member.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    memberCookie = await login(mail("member"));
  });

  beforeEach(() => {
    vi.mocked(fastify.notify.emailAgentAccess).mockClear();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await fastify.db.opportunityRepository.delete({ id: In(opportunityIds) });
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ email: mail("coordinator") });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({ id: In(agentIds) });
    await fastify.close();
  });

  it("links on create, says so, and emails the user", async () => {
    const user = await ngoUser("created");
    const res = await fastify.inject({
      method: "POST",
      url: `/agent/${agent.id}/contact`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        firstName: "Typed",
        lastName: "Name",
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        email: mail("created"),
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({
      linkedExistingUser: true,
      person: { id: user.id },
    });
    expect(fastify.notify.emailAgentAccess).toHaveBeenCalledWith({
      recipient: { email: mail("created"), name: user.name, language: "en" },
      agentTitle: agent.title,
    });
  });

  it("says a new contact wasn't linked and sends nothing", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/agent/${agent.id}/contact`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        firstName: "Brand",
        lastName: "New",
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        email: mail("brand-new"),
      },
    });
    expect(res.statusCode).toBe(201);
    personIds.push(res.json().data.person.id);
    expect(res.json().data.linkedExistingUser).toBe(false);
    expect(fastify.notify.emailAgentAccess).not.toHaveBeenCalled();
  });

  it("moves an edited contact onto the existing NGO user and emails them", async () => {
    const user = await ngoUser("edited");
    const contact = await placeholderContact("edited");

    const res = await editEmail(contact.id, mail("edited").toUpperCase());

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      id: contact.id,
      linkedExistingUser: true,
      status: AgentMembershipStatus.ACTIVE,
      person: { id: user.id },
    });
    expect(await membershipsOf(user.id)).toMatchObject([
      { id: contact.id, status: AgentMembershipStatus.ACTIVE },
    ]);
    expect(
      await fastify.db.personRepository.existsBy({ id: contact.personId }),
    ).toBe(false);
    expect(fastify.notify.emailAgentAccess).toHaveBeenCalledTimes(1);
  });

  it("activates the user's existing membership and drops the edited contact", async () => {
    const user = await ngoUser("pending");
    const pending = await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: user.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.PENDING,
      }),
    );
    const contact = await placeholderContact("pending");

    const res = await editEmail(contact.id, mail("pending"));

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      id: pending.id,
      linkedExistingUser: true,
    });
    expect(
      await fastify.db.agentPersonRepository.existsBy({ id: contact.id }),
    ).toBe(false);
    expect(await membershipsOf(user.id)).toMatchObject([
      { id: pending.id, status: AgentMembershipStatus.ACTIVE },
    ]);
    expect(fastify.notify.emailAgentAccess).toHaveBeenCalledTimes(1);
  });

  it("doesn't email a user who already had access", async () => {
    const user = await ngoUser("active");
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: user.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    const contact = await placeholderContact("active");

    const res = await editEmail(contact.id, mail("active"));

    expect(res.json().data.linkedExistingUser).toBe(true);
    expect(fastify.notify.emailAgentAccess).not.toHaveBeenCalled();
  });

  it("moves the placeholder's opportunity contact onto the user", async () => {
    const user = await ngoUser("opportunity");
    const contact = await placeholderContact("opportunity");
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Contact Link Opportunity ${suffix}`,
        type: OpportunityType.REGULAR,
        agentId: agent.id,
        contactPersonId: contact.personId,
      }),
    );
    opportunityIds.push(opportunity.id);

    await editEmail(contact.id, mail("opportunity"));

    const moved = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity.id,
    });
    expect(moved.contactPersonId).toBe(user.id);
    expect(
      await fastify.db.personRepository.existsBy({ id: contact.personId }),
    ).toBe(false);
  });

  it("says which typed fields weren't applied to the user's own profile", async () => {
    await ngoUser("typed");
    const contact = await placeholderContact("typed");
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}/contact/${contact.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { email: mail("typed"), phone: "+49 30 1111111" },
    });
    expect(res.json().message).toContain("phone");
  });

  it("doesn't email a user who already had access under another role", async () => {
    const user = await ngoUser("other-role");
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: user.id,
        role: AgentRoleType.SOCIAL_WORKER,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    const contact = await placeholderContact("other-role");

    const res = await editEmail(contact.id, mail("other-role"));

    expect(res.json().data.linkedExistingUser).toBe(true);
    expect(fastify.notify.emailAgentAccess).not.toHaveBeenCalled();
  });

  it("doesn't link a deactivated NGO account", async () => {
    const user = await ngoUser("inactive");
    await fastify.db.userRepository.update(
      { personId: user.id },
      { isActive: false },
    );
    const contact = await placeholderContact("inactive");

    const res = await editEmail(contact.id, mail("inactive"));

    expect(res.json().data).toMatchObject({
      id: contact.id,
      linkedExistingUser: false,
    });
  });

  it("links a placeholder that already carries the user's email when it's saved again", async () => {
    const user = await ngoUser("same-email");
    const person = await savePerson(
      "Same email placeholder",
      mail("same-email"),
    );
    const contact = await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );

    const res = await editEmail(contact.id, mail("same-email"));

    expect(res.json().data).toMatchObject({
      linkedExistingUser: true,
      person: { id: user.id },
    });
  });

  it("only overwrites the email when it belongs to a non-NGO user", async () => {
    const volunteer = await savePerson("Volunteer", mail("volunteer"));
    await saveUser(mail("volunteer"), UserRole.VOLUNTEER, volunteer);
    const contact = await placeholderContact("volunteer");

    const res = await editEmail(contact.id, mail("volunteer"));

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      id: contact.id,
      linkedExistingUser: false,
      person: { id: contact.personId, email: mail("volunteer") },
    });
    expect(fastify.notify.emailAgentAccess).not.toHaveBeenCalled();
  });

  it("doesn't link when an NGO member edits the email", async () => {
    await ngoUser("member-edit");
    const contact = await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: (await savePerson("Active contact", mail("active-contact")))
          .id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );

    const res = await editEmail(contact.id, mail("member-edit"), memberCookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      id: contact.id,
      linkedExistingUser: false,
    });
    expect(fastify.notify.emailAgentAccess).not.toHaveBeenCalled();
  });
});
