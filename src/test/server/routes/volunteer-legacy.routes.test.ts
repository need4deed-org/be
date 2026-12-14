import { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataSource } from "../../../data/data-source";
import LeadFrom from "../../../data/entity/lead.entity";
import Address from "../../../data/entity/location/address.entity";
import StatisticsEvent from "../../../data/entity/statistics-event.entity";
import VolunteerLeadFrom from "../../../data/entity/volunteer/volunteer-lead-from.entity";
import { getRepository } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

describe("POST /volunteer/legacy", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const email = `legacy-volunteer-${suffix}@test.need4deed.org`;
  let volunteerId: number | undefined;
  const extraVolunteerIds: number[] = [];
  let lead: LeadFrom;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    lead = await dataSource.manager.save(
      new LeadFrom({ title: `Legacy source ${suffix}` }),
    );
  });

  afterAll(async () => {
    for (const id of [volunteerId, ...extraVolunteerIds]) {
      if (!id) {
        continue;
      }
      const volunteer = await fastify.db.volunteerRepository.findOneOrFail({
        where: { id },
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
    await dataSource.manager.delete(StatisticsEvent, {
      valueKey: String(lead.id),
      metric: "lead-from",
    });
    await dataSource.manager.delete(LeadFrom, lead.id);
    await fastify.close();
  });

  it("posts the new volunteer to the arrivals channel", async () => {
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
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
        lead_from: `${lead.title}, ${lead.title}`,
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
    expect(
      (
        await fastify.db.volunteerRepository.findOneByOrFail({
          id: volunteerId,
        })
      ).isLeadFromStatisticsEligible,
    ).toBe(true);
    const answers = await dataSource.manager.findBy(VolunteerLeadFrom, {
      volunteerId,
    });
    expect(answers).toEqual([
      expect.objectContaining({
        leadFromId: lead.id,
        statisticsEventId: expect.any(Number),
      }),
    ]);
    expect(
      (await dataSource.manager.findOneByOrFail(LeadFrom, { id: lead.id }))
        .count,
    ).toBe(1);
    expect(arrival).toHaveBeenCalledWith(
      expect.stringContaining(
        `New volunteer arrived: Legacy Volunteer${suffix}`,
      ),
    );
    expect(emailRegistration).toHaveBeenCalledWith({
      email,
      name: `Legacy Volunteer${suffix}`,
    });
    arrival.mockRestore();
    emailRegistration.mockRestore();
  });

  it("answers 200 when the confirmation email fails", async () => {
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
      .mockRejectedValue(new Error("smtp down"));

    const res = await fastify.inject({
      method: "POST",
      url: "/volunteer/legacy",
      payload: {
        full_name: `Legacy Mailfail${suffix}`,
        phone: "+491701234568",
        email: `legacy-mailfail-${suffix}@test.need4deed.org`,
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
    extraVolunteerIds.push(res.json().data.id);
    expect(emailRegistration).toHaveBeenCalledOnce();
    arrival.mockRestore();
    emailRegistration.mockRestore();
  });

  it("429s the 61st submission from one IP within the window", async () => {
    const submit = () =>
      fastify.inject({
        method: "POST",
        url: "/volunteer/legacy",
        remoteAddress: `203.0.113.${Number(suffix) % 250}`,
        headers: { "content-type": "application/x-unparsed" },
        payload: "x",
      });
    for (let i = 0; i < 60; i++) {
      expect((await submit()).statusCode).not.toBe(429);
    }
    expect((await submit()).statusCode).toBe(429);
  });
});
