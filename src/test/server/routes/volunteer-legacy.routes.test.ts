import { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import { getRepository } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

describe("POST /volunteer/legacy", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const email = `legacy-volunteer-${suffix}@test.need4deed.org`;
  let volunteerId: number | undefined;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    if (volunteerId) {
      const volunteer = await fastify.db.volunteerRepository.findOneOrFail({
        where: { id: volunteerId },
        relations: ["person"],
      });
      await fastify.db.volunteerRepository.delete({ id: volunteer.id });
      await fastify.db.dealRepository.delete({ id: volunteer.dealId });
      await fastify.db.personRepository.delete({ id: volunteer.personId });
      if (volunteer.person.addressId) {
        await getRepository(dataSource, Address).delete({
          id: volunteer.person.addressId,
        });
      }
    }
    await fastify.close();
  });

  it("posts the new volunteer to the arrivals channel", async () => {
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);

    const res = await fastify.inject({
      method: "POST",
      url: "/volunteer/legacy",
      payload: {
        full_name: `Legacy Volunteer${suffix}`,
        phone: "+491701234567",
        email,
        postal_code: 10115,
        good_conduct_certificate: "No",
        if_measles_vaccination: false,
        lead_from: "",
        schedule: [],
        preferred_berlin_locations: [],
        activities: [],
        skills: [],
        native_languages: [],
        fluent_languages: [],
        intermediate_languages: [],
        comments: "",
        language: "en",
      },
    });

    expect(res.statusCode).toBe(200);
    volunteerId = res.json().data.id;
    expect(arrival).toHaveBeenCalledWith(
      expect.stringContaining(
        `New volunteer arrived: Legacy Volunteer${suffix}`,
      ),
    );
    arrival.mockRestore();
  });

  it("429s the 21st submission from one IP within the window", async () => {
    const submit = () =>
      fastify.inject({
        method: "POST",
        url: "/volunteer/legacy",
        remoteAddress: `203.0.113.${Number(suffix) % 250}`,
        headers: { "content-type": "application/x-unparsed" },
        payload: "x",
      });
    for (let i = 0; i < 20; i++) {
      expect((await submit()).statusCode).not.toBe(429);
    }
    expect((await submit()).statusCode).toBe(429);
  });
});
