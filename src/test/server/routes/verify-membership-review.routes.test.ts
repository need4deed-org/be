import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import TrustedDomain from "../../../data/entity/trusted-domain.entity";
import User from "../../../data/entity/user.entity";
import { AgentPersonSource } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { getActiveAgentMemberships } from "../../../server/utils/data/get-agent-memberships";
import { randomNumericSuffix, uniqueRemoteAddress } from "../../random";

const PASSWORD = "test_password";

describe("verify-email reviews a pre-existing Person's NGO memberships", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const ngoDomain = `ngo-${suffix}.example`;
  const trustedDomain = `trusted-${suffix}.example`;
  const evilDomain = `evil-${suffix}.example`;
  const agentIds: number[] = [];
  const personIds: number[] = [];
  const emails: string[] = [];
  let arrival: ReturnType<typeof vi.spyOn>;

  async function makeAgent(name: string) {
    const agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Review ${name} ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );
    agentIds.push(agent.id);
    return agent;
  }

  async function makeContact(
    email: string,
    agent: Agent,
    {
      fromForm = true,
      withLogin = false,
      role = UserRole.AGENT,
    }: { fromForm?: boolean; withLogin?: boolean; role?: UserRole } = {},
  ) {
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: "Contact",
        lastName: email.split("@")[0],
        email,
      }),
    );
    personIds.push(person.id);
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        source: fromForm ? AgentPersonSource.PUBLIC_FORM : null,
      }),
    );
    if (withLogin) {
      emails.push(email);
      await fastify.db.userRepository.save(
        new User({
          email,
          password: await hashPassword(PASSWORD),
          role,
          isActive: true,
          language: "en",
          timezone: "CET",
          personId: person.id,
        }),
      );
    }
    return person;
  }

  async function registerAndVerify(email: string, role = UserRole.AGENT) {
    emails.push(email);
    const registered = await fastify.inject({
      method: "POST",
      url: "/user",
      remoteAddress: uniqueRemoteAddress(),
      payload: {
        email,
        password: PASSWORD,
        role,
        person: { firstName: "Reg", lastName: "Istrant" },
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
  }

  const statusOf = async (agentId: number, personId: number) =>
    (
      await fastify.db.agentPersonRepository.findOneByOrFail({
        agentId,
        personId,
      })
    ).status;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    vi.spyOn(fastify.notify, "emailVerification").mockResolvedValue(undefined);
    vi.spyOn(fastify.notify, "passwordReset").mockResolvedValue(undefined);
    arrival = vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    await fastify.db.trustedDomainRepository.save(
      new TrustedDomain({ domain: trustedDomain }),
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await fastify.db.userRepository.delete({ email: In(emails) });
    await fastify.db.agentPersonRepository.delete({ agentId: In(agentIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.personRepository.delete({ email: In(emails) });
    await fastify.db.agentRepository.delete({ id: In(agentIds) });
    await fastify.db.trustedDomainRepository.delete({ domain: trustedDomain });
    await fastify.close();
  });

  it("demotes a membership the self-registration rule wouldn't grant and asks coordinators", async () => {
    const agent = await makeAgent("target");
    await makeContact(`colleague@${ngoDomain}`, agent, {
      fromForm: false,
      withLogin: true,
    });
    const email = `mallory@${evilDomain}`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.PENDING,
    );
    expect(await getActiveAgentMemberships(contact.id)).toEqual([]);
    await vi.waitFor(() =>
      expect(
        arrival.mock.calls.some(([text]) =>
          String(text).includes(`(id:${agent.id}) is waiting for approval`),
        ),
      ).toBe(true),
    );
  });

  it("keeps a membership vouched for by an active colleague on the same domain", async () => {
    const agent = await makeAgent("colleague");
    await makeContact(`boss@${ngoDomain}`, agent, {
      fromForm: false,
      withLogin: true,
    });
    const email = `ana@${ngoDomain}`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.ACTIVE,
    );
    expect(
      (
        await fastify.db.agentPersonRepository.findOneByOrFail({
          agentId: agent.id,
          personId: contact.id,
        })
      ).source,
    ).toBeNull();
  });

  it("doesn't let the Person vouch for itself", async () => {
    const agent = await makeAgent("alone");
    const email = `solo@solo-${suffix}.example`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.PENDING,
    );
  });

  it("keeps a membership on a trusted domain", async () => {
    const agent = await makeAgent("trusted");
    const email = `tom@${trustedDomain}`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.ACTIVE,
    );
  });

  it("leaves a volunteer's contact membership alone", async () => {
    const agent = await makeAgent("volunteer");
    const email = `vera@vol-${suffix}.example`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email, UserRole.VOLUNTEER);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.ACTIVE,
    );
  });

  it("doesn't let a form-made colleague without a login vouch", async () => {
    const agent = await makeAgent("form-colleague");
    await makeContact(`second@twin-${suffix}.example`, agent);
    const email = `first@twin-${suffix}.example`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.PENDING,
    );
  });

  it("keeps a membership a coordinator added", async () => {
    const agent = await makeAgent("coordinator-added");
    const email = `lead@small-${suffix}.example`;
    const contact = await makeContact(email, agent, { fromForm: false });

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.ACTIVE,
    );
  });

  it("doesn't let a form-made contact with a volunteer login vouch", async () => {
    const agent = await makeAgent("volunteer-voucher");
    await makeContact(`vol@vouch-${suffix}.example`, agent, {
      withLogin: true,
      role: UserRole.VOLUNTEER,
    });
    const email = `agent@vouch-${suffix}.example`;
    const contact = await makeContact(email, agent);

    await registerAndVerify(email);

    expect(await statusOf(agent.id, contact.id)).toBe(
      AgentMembershipStatus.PENDING,
    );
  });
});
