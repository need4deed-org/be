import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityLegacyType,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { lockPersonEmail } from "../../../server/utils/data/resolve-person-by-email";
import { randomNumericSuffix, uniqueRemoteAddress } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("POST /opportunity/legacy — the submitter's Person", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const domain = `legacy-submitter-${suffix}.example`;
  const mail = (name: string) => `${name}-${suffix}@${domain}`;
  let plz: string;
  const agents: Record<string, Agent> = {};
  const addressIds: number[] = [];
  const opportunityIds: number[] = [];
  const personIds: number[] = [];
  const userIds: number[] = [];
  let arrival: ReturnType<typeof vi.spyOn>;

  async function makeAgent(name: string, unclaimed = false) {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    plz = postcode.value;
    const address = await getRepository(dataSource, Address).save(
      new Address({
        street: `Submitterweg-${name}-${suffix} 1`,
        postcodeId: postcode.id,
      }),
    );
    addressIds.push(address.id);
    agents[name] = await fastify.db.agentRepository.save(
      new Agent({
        title: `Submitter ${name} ${suffix}`,
        addressId: address.id,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
        unclaimed,
      }),
    );
    return agents[name];
  }

  async function submit(
    agent: string,
    submitter: { email: string; name?: string; phone?: string },
    ip = uniqueRemoteAddress(),
  ) {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/legacy",
      remoteAddress: ip,
      payload: {
        title: `Submitter opportunity ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        languages: [],
        activities: [],
        skills: [],
        rac_address: `Submitterweg-${agent}-${suffix} 1`,
        rac_plz: plz,
        rac_email: submitter.email,
        rac_full_name: submitter.name ?? "",
        rac_phone: submitter.phone ?? "",
      },
    });
    if (res.statusCode === 200) {
      opportunityIds.push(res.json().data.id);
    }
    return res;
  }

  async function savePerson(fields: Partial<Person>) {
    const person = await fastify.db.personRepository.save(new Person(fields));
    personIds.push(person.id);
    return person;
  }

  async function saveAccount(person: Person, role = UserRole.AGENT) {
    const user = await fastify.db.userRepository.save(
      new User({
        email: person.email!,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        language: "en",
        timezone: "CET",
        personId: person.id,
      }),
    );
    userIds.push(user.id);
    return user;
  }

  const membership = (agentId: number, personId: number) =>
    fastify.db.agentPersonRepository.findOneBy({ agentId, personId });

  const opportunityOf = (id: number) =>
    fastify.db.opportunityRepository.findOneByOrFail({ id });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    vi.spyOn(fastify.notify, "emailVerification").mockResolvedValue(undefined);
    vi.spyOn(fastify.notify, "passwordReset").mockResolvedValue(undefined);
    await Promise.all([
      makeAgent("own"),
      makeAgent("other"),
      makeAgent("hidden", true),
    ]);
    const domainContact = await savePerson({
      firstName: "Domain",
      email: mail("domain-contact"),
    });
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agents.other.id,
        personId: domainContact.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );
  });

  afterEach(() => {
    arrival?.mockRestore();
  });

  function spyArrival() {
    arrival = vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    return arrival;
  }

  afterAll(async () => {
    vi.restoreAllMocks();
    const opportunities = await fastify.db.opportunityRepository.findBy({
      id: In(opportunityIds),
    });
    await fastify.db.opportunityRepository.delete({ id: In(opportunityIds) });
    await fastify.db.dealRepository.delete({
      id: In(opportunities.map((o) => o.dealId)),
    });
    const agentIds = Object.values(agents).map((a) => a.id);
    await fastify.db.agentPersonRepository.delete({ agentId: In(agentIds) });
    await fastify.db.userRepository.delete({ id: In(userIds) });
    await fastify.db.userRepository
      .createQueryBuilder()
      .delete()
      .where("email LIKE :pattern", { pattern: `%@${domain}` })
      .execute();
    const contactIds = opportunities
      .map((o) => o.contactPersonId)
      .filter((id): id is number => !!id);
    const persons = await fastify.db.personRepository
      .createQueryBuilder("p")
      .where("p.id IN (:...ids) OR p.email LIKE :pattern", {
        ids: [0, ...personIds, ...contactIds],
        pattern: `%@${domain}`,
      })
      .getMany();
    await fastify.db.personRepository.delete({
      id: In(persons.map((p) => p.id)),
    });
    const personAddressIds = persons
      .map((p) => p.addressId)
      .filter((id): id is number => !!id);
    await fastify.db.agentRepository.delete({ id: In(agentIds) });
    await getRepository(dataSource, Address).delete({
      id: In([...addressIds, ...personAddressIds]),
    });
    await fastify.close();
  });

  it("an NGO user submitting for another NGO gets no membership and no data change", async () => {
    const notice = spyArrival();
    const person = await savePerson({
      firstName: "Nora",
      lastName: "Member",
      phone: "+49 30 1",
      email: mail("ngo-user"),
    });
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agents.own.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );
    await saveAccount(person);

    const res = await submit("other", {
      email: mail("ngo-user"),
      name: "Mallory Attacker",
      phone: "+49 30 666",
    });

    expect(res.statusCode).toBe(200);
    expect(await membership(agents.other.id, person.id)).toBeNull();
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded).toMatchObject({
      firstName: "Nora",
      lastName: "Member",
      phone: "+49 30 1",
    });
    const opportunity = await opportunityOf(res.json().data.id);
    expect(opportunity.contactPersonId).not.toBe(person.id);
    expect(opportunity.submittedByPersonId).toBeNull();
    const contact = await fastify.db.personRepository.findOneByOrFail({
      id: opportunity.contactPersonId!,
    });
    expect(contact.email).toBeNull();
    await vi.waitFor(() =>
      expect(
        notice.mock.calls.some(([text]) =>
          String(text).includes(`existing account (person ${person.id})`),
        ),
      ).toBe(true),
    );
  });

  it("an NGO user submitting for their own NGO stays its contact, unchanged", async () => {
    const person = await savePerson({
      firstName: "Olga",
      lastName: "Own",
      phone: "+49 30 2",
      email: mail("own-user"),
    });
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agents.own.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );
    await saveAccount(person);
    spyArrival();

    const res = await submit("own", {
      email: mail("own-user"),
      name: "Other Name",
    });

    expect(res.statusCode).toBe(200);
    const opportunity = await opportunityOf(res.json().data.id);
    expect(opportunity.contactPersonId).toBe(person.id);
    expect(opportunity.submittedByPersonId).toBeNull();
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded).toMatchObject({ firstName: "Olga", lastName: "Own" });
  });

  it("a Person without a login keeps filled fields, gets empty ones filled, and its address isn't patched", async () => {
    spyArrival();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const address = await getRepository(dataSource, Address).save(
      new Address({ street: `Bestehend-${suffix} 3`, postcodeId: postcode.id }),
    );
    addressIds.push(address.id);
    const filled = await savePerson({
      firstName: "Fred",
      lastName: "Filled",
      email: mail("filled"),
      addressId: address.id,
    });

    const res = await submit("own", {
      email: mail("filled"),
      name: "Changed Name",
      phone: "+49 30 3",
    });

    expect(res.statusCode).toBe(200);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: filled.id,
    });
    expect(reloaded).toMatchObject({
      firstName: "Fred",
      lastName: "Filled",
      phone: "+49 30 3",
      addressId: address.id,
    });
    const keptAddress = await getRepository(
      dataSource,
      Address,
    ).findOneByOrFail({
      id: address.id,
    });
    expect(keptAddress.street).toBe(`Bestehend-${suffix} 3`);
    expect(await membership(agents.own.id, filled.id)).toMatchObject({
      status: AgentMembershipStatus.ACTIVE,
    });
  });

  it("doesn't add another person's last name to a no-login Person", async () => {
    spyArrival();
    const fred = await savePerson({ firstName: "Fred", email: mail("fred") });

    expect(
      (await submit("own", { email: mail("fred"), name: "Mallory Attacker" }))
        .statusCode,
    ).toBe(200);

    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: fred.id,
    });
    expect(reloaded.lastName).toBeNull();
  });

  it("fills the last name when the first name matches", async () => {
    spyArrival();
    const fred = await savePerson({ firstName: "Fred", email: mail("fred-2") });

    await submit("own", { email: mail("fred-2"), name: "fred Filled" });

    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: fred.id,
    });
    expect(reloaded.lastName).toBe("Filled");
  });

  it("splits a new contact's name and falls back to the email's local part", async () => {
    spyArrival();
    await submit("own", { email: mail("multi"), name: "Anna van der Berg" });
    await submit("own", { email: mail("blank"), name: "   " });

    expect(
      await fastify.db.personRepository.findOneByOrFail({
        email: mail("multi"),
      }),
    ).toMatchObject({
      firstName: "Anna",
      middleName: "van der",
      lastName: "Berg",
    });
    expect(
      (
        await fastify.db.personRepository.findOneByOrFail({
          email: mail("blank"),
        })
      ).firstName,
    ).toBe(`blank-${suffix}`);
  });

  it("gives a no-login Person on a shared address its own address", async () => {
    spyArrival();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const shared = await getRepository(dataSource, Address).save(
      new Address({ street: `Geteilt-${suffix} 9`, postcodeId: postcode.id }),
    );
    addressIds.push(shared.id);
    const sharer = await savePerson({
      firstName: "Sharer",
      addressId: shared.id,
    });
    const person = await savePerson({
      firstName: "Shira",
      email: mail("shared-address"),
      addressId: shared.id,
    });

    await submit("own", { email: mail("shared-address") });

    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded.addressId).not.toBe(shared.id);
    const keptShared = await getRepository(dataSource, Address).findOneByOrFail(
      { id: shared.id },
    );
    expect(keptShared.street).toBe(`Geteilt-${suffix} 9`);
    expect(
      (await fastify.db.personRepository.findOneByOrFail({ id: sharer.id }))
        .addressId,
    ).toBe(shared.id);
  });

  async function waitForBlockedBy(pid: number, waiters = 1) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const [{ blocked }] = await dataSource.query(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE $1 = ANY(pg_blocking_pids(pid))`,
        [pid],
      );
      if (blocked >= waiters) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`waiter ${waiters} never blocked on the held lock`);
  }

  it("keeps an address a concurrent change gives the no-login Person", async () => {
    spyArrival();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const person = await savePerson({
      firstName: "Rita",
      email: mail("race-address"),
    });
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    let own: Address;
    let pending: Promise<Awaited<ReturnType<typeof submit>>>;
    try {
      await runner.startTransaction();
      await runner.manager.findOne(Person, {
        where: { id: person.id },
        lock: { mode: "pessimistic_write" },
      });
      own = await runner.manager.save(
        new Address({ street: `Eigen-${suffix} 3`, postcodeId: postcode.id }),
      );
      addressIds.push(own.id);
      await runner.manager.update(
        Person,
        { id: person.id },
        { addressId: own.id },
      );
      const [{ pid }] = await runner.query("SELECT pg_backend_pid() AS pid");
      pending = Promise.resolve(submit("own", { email: mail("race-address") }));
      await waitForBlockedBy(pid);
      await runner.commitTransaction();
    } finally {
      if (runner.isTransactionActive) {
        await runner.rollbackTransaction();
      }
      await runner.release();
    }

    expect((await pending).statusCode).toBe(200);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded.addressId).toBe(own.id);
  });

  it("keeps a phone a concurrent change gives the no-login Person", async () => {
    spyArrival();
    const person = await savePerson({
      firstName: "Pia",
      email: mail("race-phone"),
    });

    const res = await submitWhileLocked(
      person.id,
      (manager) =>
        manager.update(
          Person,
          { id: person.id },
          { phone: "+49 30 coordinator", lastName: "Coordinator" },
        ),
      { email: mail("race-phone"), name: "Pia Form", phone: "+49 30 form" },
    );

    expect(res.statusCode).toBe(200);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded.phone).toBe("+49 30 coordinator");
    expect(reloaded.lastName).toBe("Coordinator");
  });

  it("leaves a Person alone that gets a login while the form waits", async () => {
    spyArrival();
    const person = await savePerson({
      firstName: "Vera",
      email: mail("race-login"),
    });

    const res = await submitWhileLocked(
      person.id,
      async (manager) => {
        const user = await manager.save(
          new User({
            email: person.email!,
            password: await hashPassword(PASSWORD),
            role: UserRole.AGENT,
            isActive: true,
            language: "en",
            timezone: "CET",
            personId: person.id,
          }),
        );
        userIds.push(user.id);
      },
      { email: mail("race-login"), name: "Vera Form", phone: "+49 30 form" },
    );

    expect(res.statusCode).toBe(200);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded.phone).toBeNull();
    expect(reloaded.lastName).toBeNull();
    expect(reloaded.addressId).toBeNull();
    expect(await membership(agents.own.id, person.id)).toBeNull();
  });

  async function submitWhileLocked(
    personId: number,
    change: (manager: EntityManager) => Promise<unknown>,
    submitter: { email: string; name?: string; phone?: string },
  ) {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    let pending: Promise<Awaited<ReturnType<typeof submit>>>;
    try {
      await runner.startTransaction();
      await runner.manager.findOne(Person, {
        where: { id: personId },
        lock: { mode: "pessimistic_write" },
      });
      await change(runner.manager);
      const [{ pid }] = await runner.query("SELECT pg_backend_pid() AS pid");
      pending = Promise.resolve(submit("own", submitter));
      await waitForBlockedBy(pid);
      await runner.commitTransaction();
    } finally {
      if (runner.isTransactionActive) {
        await runner.rollbackTransaction();
      }
      await runner.release();
    }
    return pending;
  }

  const personsWithEmail = (email: string) =>
    fastify.db.personRepository
      .createQueryBuilder("p")
      .where("lower(p.email) = :email", { email: email.toLowerCase() })
      .orderBy("p.id")
      .getMany();

  it("uses the next no-login Person when the first is deleted while the form waits", async () => {
    spyArrival();
    const email = mail("race-deleted");
    const first = await savePerson({ firstName: "Dana", email });
    const second = await savePerson({ firstName: "Dana", email });

    const res = await submitWhileLocked(
      first.id,
      (manager) => manager.delete(Person, { id: first.id }),
      { email, name: "Dana Deleted", phone: "+49 30 form" },
    );

    expect(res.statusCode).toBe(200);
    expect((await personsWithEmail(email)).map((p) => p.id)).toEqual([
      second.id,
    ]);
    expect(await membership(agents.own.id, second.id)).toMatchObject({
      status: AgentMembershipStatus.ACTIVE,
    });
  });

  it("leaves a Person alone whose email changes while the form waits", async () => {
    spyArrival();
    const email = mail("race-reemail");
    const moved = mail("race-reemail-moved");
    const person = await savePerson({ firstName: "Emil", email });

    const res = await submitWhileLocked(
      person.id,
      (manager) => manager.update(Person, { id: person.id }, { email: moved }),
      { email, name: "Emil Email", phone: "+49 30 form" },
    );

    expect(res.statusCode).toBe(200);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(reloaded.phone).toBeNull();
    expect(await membership(agents.own.id, person.id)).toBeNull();
    const [created] = await personsWithEmail(email);
    expect(created.id).not.toBe(person.id);
    expect(created.phone).toBe("+49 30 form");
  });

  type Injected = Awaited<ReturnType<typeof fastify.inject>>;

  // Postgres queues advisory lock waiters in order, so starting them one by one fixes who goes first
  async function whileEmailLocked(
    email: string,
    starts: (() => Promise<Injected>)[],
  ): Promise<Injected[]> {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    const pending: Promise<Injected>[] = [];
    try {
      await runner.startTransaction();
      await lockPersonEmail(runner.manager, email);
      const [{ pid }] = await runner.query("SELECT pg_backend_pid() AS pid");
      for (const start of starts) {
        const request = Promise.resolve(start());
        request.catch(() => undefined);
        pending.push(request);
        await waitForBlockedBy(pid, pending.length);
      }
      await runner.commitTransaction();
    } catch (err) {
      if (runner.isTransactionActive) {
        await runner.rollbackTransaction();
      }
      await Promise.allSettled(pending);
      throw err;
    } finally {
      await runner.release();
    }
    return Promise.all(pending);
  }

  async function race(
    email: string,
    first: () => Promise<Injected>,
    second: () => Promise<Injected>,
    reversed: boolean,
  ): Promise<[Injected, Injected]> {
    if (reversed) {
      const [b, a] = await whileEmailLocked(email, [second, first]);
      return [a, b];
    }
    const [a, b] = await whileEmailLocked(email, [first, second]);
    return [a, b];
  }

  async function adminCookie(tag: string) {
    const admin = await savePerson({
      firstName: "Admin",
      email: mail(`admin-${tag}`),
    });
    const user = await saveAccount(admin, UserRole.ADMIN);
    return {
      access: fastify.jwt.sign({
        id: user.id,
        email: user.email,
        role: user.role,
        type: "access",
      }),
    };
  }

  async function registerForVerify(email: string, firstName: string) {
    const registered = await fastify.inject({
      method: "POST",
      url: "/user",
      remoteAddress: uniqueRemoteAddress(),
      payload: {
        email,
        password: PASSWORD,
        role: UserRole.AGENT,
        person: { firstName, lastName: "Racer" },
      },
    });
    expect(registered.statusCode).toBe(201);
    const token = fastify.jwt.sign({
      id: registered.json().id,
      email,
      type: "verify",
    });
    return () =>
      fastify.inject({
        method: "POST",
        url: "/user/verify-email",
        payload: { token },
      });
  }

  it("two quick submits for a new email create one Person", async () => {
    spyArrival();
    const email = mail("race-new");

    const responses = await whileEmailLocked(email, [
      () => submit("own", { email, name: "Dora Double" }),
      () => submit("own", { email: email.toUpperCase(), name: "Dora Double" }),
    ]);

    expect(responses.map((res) => res.statusCode)).toEqual([200, 200]);
    expect(await personsWithEmail(email)).toHaveLength(1);
  });

  const orders = [
    { order: "form first", reversed: false },
    { order: "form last", reversed: true },
  ];

  it.each(orders)(
    "a sign-up verified while the form is submitted ends with one Person ($order)",
    async ({ reversed }) => {
      spyArrival();
      const email = mail(`race-verify-${reversed}`);
      const verify = await registerForVerify(email, "Vic");

      const [submitted, verified] = await race(
        email,
        () => submit("own", { email, name: "Vic Verify" }),
        verify,
        reversed,
      );

      expect(submitted.statusCode).toBe(200);
      expect(verified.statusCode).toBe(200);
      expect(await personsWithEmail(email)).toHaveLength(1);
    },
  );

  it.each(orders)(
    "a user an admin creates while the form is submitted shares one Person ($order)",
    async ({ reversed }) => {
      spyArrival();
      const email = mail(`race-admin-${reversed}`);
      const cookies = await adminCookie(`create-${reversed}`);

      const [submitted, created] = await race(
        email,
        () => submit("own", { email, name: "Ada Admin" }),
        () =>
          fastify.inject({
            method: "POST",
            url: "/user/admin",
            cookies,
            payload: {
              email,
              password: PASSWORD,
              role: UserRole.AGENT,
              person: { firstName: "Ada", lastName: "Admin" },
            },
          }),
        reversed,
      );

      expect(submitted.statusCode).toBe(200);
      expect(created.statusCode).toBe(201);
      expect(await personsWithEmail(email)).toHaveLength(1);
    },
  );

  it.each([
    { order: "contact first", reversed: false },
    { order: "contact last", reversed: true },
  ])(
    "a contact staff add while the sign-up is verified shares one Person ($order)",
    async ({ reversed }) => {
      vi.spyOn(fastify.notify, "emailAgentAccess").mockResolvedValue(undefined);
      const email = mail(`race-contact-${reversed}`);
      const cookies = await adminCookie(`contact-${reversed}`);
      const verify = await registerForVerify(email, "Cora");

      const [added, verified] = await race(
        email,
        () =>
          fastify.inject({
            method: "POST",
            url: `/agent/${agents.other.id}/contact`,
            cookies,
            payload: {
              firstName: "Cora",
              lastName: "Contact",
              role: AgentRoleType.VOLUNTEER_COORDINATOR,
              email,
            },
          }),
        verify,
        reversed,
      );

      expect(added.statusCode).toBe(201);
      expect(verified.statusCode).toBe(200);
      expect(await personsWithEmail(email)).toHaveLength(1);
    },
  );

  it("a contact an NGO member adds before the sign-up is verified shares one Person", async () => {
    vi.spyOn(fastify.notify, "emailAgentAccess").mockResolvedValue(undefined);
    const email = mail("race-member-contact");
    const member = await savePerson({
      firstName: "Mia",
      email: mail("member"),
    });
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agents.other.id,
        personId: member.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );
    const memberUser = await saveAccount(member);
    const cookies = {
      access: fastify.jwt.sign({
        id: memberUser.id,
        email: memberUser.email,
        role: memberUser.role,
        type: "access",
      }),
    };
    const verify = await registerForVerify(email, "Mona");

    const [added, verified] = await whileEmailLocked(email, [
      () =>
        fastify.inject({
          method: "POST",
          url: `/agent/${agents.other.id}/contact`,
          cookies,
          payload: {
            firstName: "Mona",
            lastName: "Member",
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            email,
          },
        }),
      verify,
    ]);

    expect(added.statusCode).toBe(201);
    expect(verified.statusCode).toBe(200);
    expect(await personsWithEmail(email)).toHaveLength(1);
  });

  it.each([
    { order: "edit first", reversed: false },
    { order: "edit last", reversed: true },
  ])(
    "a contact staff re-email while the sign-up is verified shares one Person ($order)",
    async ({ reversed }) => {
      vi.spyOn(fastify.notify, "emailAgentAccess").mockResolvedValue(undefined);
      const email = mail(`race-reemail-contact-${reversed}`);
      const cookies = await adminCookie(`reemail-${reversed}`);
      const contact = await savePerson({ firstName: "Edda" });
      const contactMembership = await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId: agents.other.id,
          personId: contact.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
        }),
      );
      const verify = await registerForVerify(email, "Edda");

      const [edited, verified] = await race(
        email,
        () =>
          fastify.inject({
            method: "PATCH",
            url: `/agent/${agents.other.id}/contact/${contactMembership.id}`,
            cookies,
            payload: { email },
          }),
        verify,
        reversed,
      );

      expect(edited.statusCode).toBe(200);
      expect(verified.statusCode).toBe(200);
      expect(await personsWithEmail(email)).toHaveLength(1);
    },
  );

  it("gives a new contact the submitted address", async () => {
    spyArrival();
    await submit("own", { email: mail("new-address"), name: "Ada Address" });

    const person = await fastify.db.personRepository.findOneByOrFail({
      email: mail("new-address"),
    });
    const address = await getRepository(dataSource, Address).findOneOrFail({
      where: { id: person.addressId! },
      relations: ["postcode"],
    });
    expect(address.street).toBe(`Submitterweg-own-${suffix} 1`);
    expect(address.postcode.value).toBe(plz);
  });

  it("a hidden (unclaimed) NGO only gets a PENDING membership", async () => {
    spyArrival();
    const res = await submit("hidden", {
      email: mail("hidden-contact"),
      name: "Hilde Hidden",
    });

    expect(res.statusCode).toBe(200);
    const person = await fastify.db.personRepository.findOneByOrFail({
      email: mail("hidden-contact"),
    });
    expect(await membership(agents.hidden.id, person.id)).toMatchObject({
      status: AgentMembershipStatus.PENDING,
    });
  });

  it("a new contact submits, then registers as the NGO's user, verifies and logs in", async () => {
    spyArrival();
    const email = mail("new-contact");
    expect(
      (await submit("own", { email, name: "Nina New", phone: "+49 30 4" }))
        .statusCode,
    ).toBe(200);
    const contact = await fastify.db.personRepository.findOneByOrFail({
      email,
    });
    expect(await membership(agents.own.id, contact.id)).toMatchObject({
      status: AgentMembershipStatus.ACTIVE,
    });

    const registered = await fastify.inject({
      method: "POST",
      url: "/user",
      remoteAddress: uniqueRemoteAddress(),
      payload: {
        email,
        password: PASSWORD,
        role: UserRole.AGENT,
        person: { firstName: "Nina", lastName: "New" },
      },
    });
    expect(registered.statusCode).toBe(201);
    const verified = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: {
        token: fastify.jwt.sign({
          id: registered.json().id,
          email,
          type: "verify",
        }),
      },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json()).toMatchObject({ setPassword: true });
    const user = await fastify.db.userRepository.findOneByOrFail({ email });
    expect(user.personId).toBe(contact.id);

    const reset = await fastify.inject({
      method: "POST",
      url: "/auth/password-reset",
      payload: {
        token: verified.json().resetToken,
        newPassword: "chosen_password",
      },
    });
    expect(reset.statusCode).toBe(200);
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: "chosen_password" },
    });
    expect(login.statusCode).toBe(200);
  });

  it("429s the 61st submission from one IP within the window", async () => {
    spyArrival();
    const ip = uniqueRemoteAddress();
    for (let i = 0; i < 60; i++) {
      expect(
        (await submit("own", { email: mail(`limit-${i}`) }, ip)).statusCode,
      ).toBe(200);
    }
    expect(
      (await submit("own", { email: mail("limit-60") }, ip)).statusCode,
    ).toBe(429);
  });
});
