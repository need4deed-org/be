import { FastifyInstance } from "fastify";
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
import LeadFrom from "../../../data/entity/lead.entity";
import Address from "../../../data/entity/location/address.entity";
import StatisticsEvent from "../../../data/entity/statistics-event.entity";
import VolunteerLeadFrom from "../../../data/entity/volunteer/volunteer-lead-from.entity";
import { getRepository } from "../../../data/utils";
import logger from "../../../logger";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

describe("POST /volunteer/legacy", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const email = `legacy-volunteer-${suffix}@test.need4deed.org`;
  // Letters only: the confirmation email echoes plain names alone.
  const volunteerName = `Legacy Volunteer ${suffix.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // A unique email per submission: the shared test DB must not hold a
  // volunteer with it, or the route would (rightly) skip the email.
  const submit = (
    fields: { full_name: string; email: string; phone: string },
    leadFrom = "",
  ) =>
    fastify.inject({
      method: "POST",
      url: "/volunteer/legacy",
      payload: {
        ...fields,
        postal_code: 10115,
        good_conduct_certificate: "No",
        if_measles_vaccination: false,
        lead_from: leadFrom,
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

  const track = (res: { statusCode: number; json: () => unknown }) => {
    const id = (res.json() as { data?: { id?: number } }).data?.id;
    if (id) {
      extraVolunteerIds.push(id);
    }
    return id;
  };

  it("posts the new volunteer to the arrivals channel and emails them", async () => {
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
      .mockResolvedValue(undefined);

    const res = await submit(
      {
        full_name: volunteerName,
        phone: `+49170${suffix}1`,
        email,
      },
      `${lead.title}, ${lead.title}`,
    );

    volunteerId = (res.json() as { data?: { id?: number } }).data?.id;
    expect(res.statusCode).toBe(200);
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
      expect.stringContaining(`New volunteer arrived: ${volunteerName}`),
    );
    expect(emailRegistration).toHaveBeenCalledWith({
      email,
      name: "Legacy",
    });
  });

  it("answers 200 and logs a warning without the address when the email fails", async () => {
    vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    const mailFailEmail = `legacy-mailfail-${suffix}@test.need4deed.org`;
    const smtpError = Object.assign(
      new Error(`550 5.1.1 <${mailFailEmail}>: Recipient address rejected`),
      { code: "EENVELOPE", responseCode: 550 },
    );
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
      .mockRejectedValue(smtpError);
    const warn = vi.spyOn(logger, "warn");

    const res = await submit({
      full_name: `Legacy Mailfail${suffix}`,
      phone: `+49170${suffix}2`,
      email: mailFailEmail,
    });

    const id = track(res);
    expect(res.statusCode).toBe(200);
    expect(emailRegistration).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        `Registration confirmation email failed for volunteer ${id}: Error code=EENVELOPE responseCode=550 550 5.1.1 <<address>>: Recipient address rejected`,
      ),
    );
  });

  it("does not email a repeat submission, whatever the email's case or the phone", async () => {
    vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
      .mockResolvedValue(undefined);

    const first = await submit({
      full_name: `Legacy Repeat${suffix}`,
      phone: `+49170${suffix}3`,
      email: `legacy-repeat-${suffix}@test.need4deed.org`,
    });
    track(first);
    const again = await submit({
      full_name: `Legacy Repeat${suffix}`,
      phone: `+49170${suffix}4`,
      email: ` LEGACY-Repeat-${suffix}@Test.need4deed.org `,
    });
    track(again);

    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(emailRegistration).toHaveBeenCalledOnce();
  });

  it.each([
    "https://evil.example locked",
    "https&#58;//evil.example",
    "secure-n4d.com/login",
    "www.evil.example",
    "x@evil.example",
    "<a href=x>click</a>",
    "0170 1234567",
    "- ' -",
    "x".repeat(31),
    "a" + "\u0336".repeat(29),
  ])(
    "greets generically when the first name is not plain: %s",
    async (name) => {
      vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
      const emailRegistration = vi
        .spyOn(fastify.notify, "emailRegistration")
        .mockResolvedValue(undefined);
      const tag = randomNumericSuffix();
      const linkEmail = `legacy-link-${tag}@test.need4deed.org`;

      const res = await submit({
        full_name: name,
        phone: `+49171${tag}`,
        email: linkEmail,
      });
      track(res);

      expect(res.statusCode).toBe(200);
      expect(emailRegistration).toHaveBeenCalledWith({
        email: linkEmail,
        name: "Volunteer",
      });
    },
  );

  it.each([
    ["Anna-Lena O'Brien", "Anna-Lena"],
    ["Zoë Müller", "Zoë"],
    ["Ömer Çelik", "Ömer"],
    ["Your account is suspended call now", "Your"],
  ])("greets by the first name only: %s", async (name, greeting) => {
    vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    const emailRegistration = vi
      .spyOn(fastify.notify, "emailRegistration")
      .mockResolvedValue(undefined);
    const tag = randomNumericSuffix();

    const res = await submit({
      full_name: name,
      phone: `+49172${tag}`,
      email: `legacy-plain-${tag}@test.need4deed.org`,
    });
    track(res);

    expect(res.statusCode).toBe(200);
    expect(emailRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ name: greeting }),
    );
  });

  it.each(["keine", "a@x.org, b@y.org", "a@x.org b@y.org"])(
    "sends no email to an address that is not a single valid one: %s",
    async (address) => {
      vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
      const emailRegistration = vi
        .spyOn(fastify.notify, "emailRegistration")
        .mockResolvedValue(undefined);
      const tag = randomNumericSuffix();

      const res = await submit({
        full_name: "Anna",
        phone: `+49173${tag}`,
        email: address,
      });
      track(res);

      expect(res.statusCode).toBe(200);
      expect(emailRegistration).not.toHaveBeenCalled();
    },
  );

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
