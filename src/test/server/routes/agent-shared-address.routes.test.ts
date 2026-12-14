import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("PATCH /agent/:id address", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const coordinatorEmail = `coordinator-agent-address-${suffix}@test.need4deed.org`;
  let coordinatorCookie: string;
  let postcodeId: number;
  const agentIds: number[] = [];
  const personIds: number[] = [];
  const addressIds: number[] = [];

  const addressRepository = () => getRepository(dataSource, Address);

  async function createAddress(street: string): Promise<number> {
    const address = await addressRepository().save(
      new Address({ street, city: "Berlin", postcodeId }),
    );
    addressIds.push(address.id);
    return address.id;
  }

  async function createAgent(addressId: number): Promise<number> {
    const agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Agent Address ${suffix}-${agentIds.length}`,
        addressId,
      }),
    );
    agentIds.push(agent.id);
    return agent.id;
  }

  function patchAgent(id: number, payload: Record<string, unknown>) {
    return fastify.inject({
      method: "PATCH",
      url: `/agent/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload,
    });
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    await fastify.db.userRepository.save(
      new User({
        email: coordinatorEmail,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: coordinatorEmail, password: PASSWORD },
    });
    coordinatorCookie = login.cookies.find(
      (c) => c.name === accessCookieName,
    )!.value;

    postcodeId = (await firstSeeded(fastify.db.postcodeRepository)).id;
  });

  afterAll(async () => {
    const agents = await fastify.db.agentRepository.findBy({
      id: In(agentIds),
    });
    await fastify.db.agentRepository.delete({ id: In(agentIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    const allAddressIds = [
      ...addressIds,
      ...agents.map((agent) => agent.addressId),
    ].filter((id): id is number => typeof id === "number");
    await addressRepository().delete({ id: In(allAddressIds) });
    await fastify.db.userRepository.delete({ email: coordinatorEmail });
    await fastify.close();
  });

  it("moves the agent to a copy and leaves the contact's shared address untouched", async () => {
    const sharedAddressId = await createAddress("Shared Street 1");
    const agentId = await createAgent(sharedAddressId);
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: "Shared",
        lastName: `Contact-${suffix}`,
        addressId: sharedAddressId,
      }),
    );
    personIds.push(person.id);

    const res = await patchAgent(agentId, { addressStreet: "Agent Street 2" });
    expect(res.statusCode).toBe(204);

    const shared = await addressRepository().findOneByOrFail({
      id: sharedAddressId,
    });
    expect(shared.street).toBe("Shared Street 1");
    const contact = await fastify.db.personRepository.findOneByOrFail({
      id: person.id,
    });
    expect(contact.addressId).toBe(sharedAddressId);

    const agent = await fastify.db.agentRepository.findOneOrFail({
      where: { id: agentId },
      relations: ["address"],
    });
    expect(agent.addressId).not.toBe(sharedAddressId);
    expect(agent.address.street).toBe("Agent Street 2");
    expect(agent.address.city).toBe("Berlin");
    expect(agent.address.postcodeId).toBe(postcodeId);
  });

  it("patches an address only the agent owns in place", async () => {
    const ownAddressId = await createAddress("Own Street 1");
    const agentId = await createAgent(ownAddressId);

    const res = await patchAgent(agentId, { addressStreet: "Own Street 2" });
    expect(res.statusCode).toBe(204);

    const agent = await fastify.db.agentRepository.findOneByOrFail({
      id: agentId,
    });
    expect(agent.addressId).toBe(ownAddressId);
    const own = await addressRepository().findOneByOrFail({ id: ownAddressId });
    expect(own.street).toBe("Own Street 2");
  });
  it("moves the agent to a copy when another agent shares its address", async () => {
    const sharedAddressId = await createAddress("Twin Street 1");
    const agentId = await createAgent(sharedAddressId);
    const otherAgentId = await createAgent(sharedAddressId);

    const res = await patchAgent(agentId, { addressStreet: "Twin Street 2" });
    expect(res.statusCode).toBe(204);

    const agent = await fastify.db.agentRepository.findOneByOrFail({
      id: agentId,
    });
    expect(agent.addressId).not.toBe(sharedAddressId);
    const other = await fastify.db.agentRepository.findOneByOrFail({
      id: otherAgentId,
    });
    expect(other.addressId).toBe(sharedAddressId);
    const shared = await addressRepository().findOneByOrFail({
      id: sharedAddressId,
    });
    expect(shared.street).toBe("Twin Street 1");
  });
});
