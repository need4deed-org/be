import { FastifyInstance } from "fastify";
import {
  LangProficiency,
  LangPurpose,
  OpportunityStatusType,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Agent from "../../../data/entity/opportunity/agent.entity";
import OpportunityAuditLog from "../../../data/entity/opportunity/opportunity-audit-log.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Language from "../../../data/entity/profile/language.entity";
import User from "../../../data/entity/user.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("PATCH /opportunity/:id languages", () => {
  let fastify: FastifyInstance;
  let cookie: string;
  let agent: Agent | undefined;
  let deal: Deal | undefined;
  let opportunity: Opportunity | undefined;
  let german: Language;
  let english: Language;
  let arabic: Language;
  const suffix = randomNumericSuffix();
  const email = `coordinator-patch-languages-${suffix}@test.need4deed.org`;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    german = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
    });
    english = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "en",
    });
    arabic = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "ar",
    });
    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Patch languages NGO ${suffix}` }),
    );
    deal = await fastify.db.dealRepository.save(
      new Deal({
        type: DealType.OPPORTUNITY,
        postcodeId: (await firstSeeded(fastify.db.postcodeRepository)).id,
      }),
    );
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Patch languages ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.ACTIVE,
        agentId: agent.id,
        dealId: deal.id,
      }),
    );

    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookie = res.cookies.find((c) => c.name === accessCookieName)!.value;
  });

  afterAll(async () => {
    if (opportunity) {
      await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    }
    if (deal) {
      await fastify.db.dealRepository.delete({ id: deal.id });
    }
    if (agent) {
      await fastify.db.agentRepository.delete({ id: agent.id });
    }
    await fastify.db.userRepository.delete({ email });
    await fastify.close();
  });

  it("saves nothing when a later step of the PATCH fails", async () => {
    const before = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity!.id,
    });
    const logsBefore = await fastify.db.opportunityRepository.manager.countBy(
      OpportunityAuditLog,
      { opportunityId: opportunity!.id },
    );

    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity!.id}`,
      cookies: { [accessCookieName]: cookie },
      payload: {
        title: `Renamed ${suffix}`,
        status: OpportunityStatusType.SEARCHING,
        languagesResidents: [{ id: 2147480000, title: "Unknown" }],
      },
    });

    expect(res.statusCode, res.body).toBe(400);
    const after = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity!.id,
    });
    expect(after).toMatchObject({ title: before.title, status: before.status });
    expect(
      await fastify.db.opportunityRepository.manager.countBy(
        OpportunityAuditLog,
        { opportunityId: opportunity!.id },
      ),
    ).toBe(logsBefore);
  });

  it("keeps a language that is both main and residents' language once per purpose", async () => {
    const language = { id: german.id, title: german.title };
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity!.id}`,
      cookies: { [accessCookieName]: cookie },
      payload: {
        languagesMain: [language],
        languagesResidents: [language],
      },
    });
    expect(res.statusCode, res.body).toBe(204);

    const rows = await fastify.db.dealRepository.manager.query(
      `SELECT language_id, purpose FROM "public"."deal_language" WHERE deal_id = $1 ORDER BY purpose`,
      [deal!.id],
    );
    expect(rows).toEqual([
      { language_id: german.id, purpose: LangPurpose.GENERAL },
      { language_id: german.id, purpose: LangPurpose.RECIPIENT },
    ]);
  });

  const setLanguages = async (
    rows: [Language, LangPurpose, LangProficiency?][],
  ) => {
    const manager = fastify.db.dealRepository.manager;
    await manager.delete(DealLanguage, { dealId: deal!.id });
    await manager.save(
      rows.map(
        ([language, purpose, proficiency]) =>
          new DealLanguage({
            dealId: deal!.id,
            language,
            purpose,
            proficiency,
          }),
      ),
    );
  };

  const getLanguages = (withProficiency = false) =>
    fastify.db.dealRepository.manager.query(
      `SELECT language_id, purpose${withProficiency ? ", proficiency" : ""} FROM "public"."deal_language" WHERE deal_id = $1 ORDER BY purpose::text, language_id`,
      [deal!.id],
    );

  const patch = (payload: Record<string, unknown>) =>
    fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity!.id}`,
      cookies: { [accessCookieName]: cookie },
      payload,
    });

  it("keeps the residents' languages when only languagesMain is sent", async () => {
    await setLanguages([
      [german, LangPurpose.GENERAL],
      [arabic, LangPurpose.RECIPIENT],
      [german, LangPurpose.TRANSLATION],
    ]);

    const res = await patch({
      languagesMain: [{ id: english.id, title: english.title }],
    });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages()).toEqual([
      { language_id: english.id, purpose: LangPurpose.GENERAL },
      { language_id: arabic.id, purpose: LangPurpose.RECIPIENT },
      { language_id: german.id, purpose: LangPurpose.TRANSLATION },
    ]);
  });

  it("keeps the main languages when only refugeeLanguage is sent", async () => {
    await setLanguages([
      [german, LangPurpose.GENERAL],
      [arabic, LangPurpose.RECIPIENT],
    ]);

    const res = await patch({
      accompanyingDetails: { refugeeLanguage: [{ id: english.id }] },
    });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages()).toEqual([
      { language_id: german.id, purpose: LangPurpose.GENERAL },
      { language_id: english.id, purpose: LangPurpose.RECIPIENT },
    ]);
  });

  it("clears only the residents' languages when languagesResidents is sent empty", async () => {
    await setLanguages([
      [german, LangPurpose.GENERAL],
      [arabic, LangPurpose.RECIPIENT],
      [english, LangPurpose.TRANSLATION],
    ]);

    const res = await patch({ languagesResidents: [] });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages()).toEqual([
      { language_id: german.id, purpose: LangPurpose.GENERAL },
    ]);
  });

  it("keeps the residents' languages when a non-accompanying opportunity gets an empty refugeeLanguage", async () => {
    await setLanguages([
      [german, LangPurpose.GENERAL],
      [arabic, LangPurpose.RECIPIENT],
    ]);

    const res = await patch({ accompanyingDetails: { refugeeLanguage: [] } });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages()).toEqual([
      { language_id: german.id, purpose: LangPurpose.GENERAL },
      { language_id: arabic.id, purpose: LangPurpose.RECIPIENT },
    ]);
  });

  it("clears only the residents' languages when an accompanying opportunity gets an empty refugeeLanguage", async () => {
    await fastify.db.opportunityRepository.update(opportunity!.id, {
      type: OpportunityType.ACCOMPANYING,
    });
    try {
      await setLanguages([
        [german, LangPurpose.GENERAL],
        [arabic, LangPurpose.RECIPIENT],
        [english, LangPurpose.TRANSLATION],
      ]);

      const res = await patch({
        accompanyingDetails: { refugeeLanguage: [] },
      });
      expect(res.statusCode, res.body).toBe(204);

      expect(await getLanguages()).toEqual([
        { language_id: german.id, purpose: LangPurpose.GENERAL },
      ]);
    } finally {
      await fastify.db.opportunityRepository.update(opportunity!.id, {
        type: OpportunityType.REGULAR,
      });
    }
  });

  it("keeps the proficiency of re-sent languages, including translation re-saved as recipient", async () => {
    await setLanguages([
      [german, LangPurpose.GENERAL, LangProficiency.FLUENT],
      [arabic, LangPurpose.RECIPIENT, LangProficiency.NATIVE],
      [english, LangPurpose.TRANSLATION, LangProficiency.BEGINNER],
    ]);

    const res = await patch({
      accompanyingDetails: {
        refugeeLanguage: [{ id: arabic.id }, { id: english.id }],
      },
    });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages(true)).toEqual(
      [
        [german, LangPurpose.GENERAL, LangProficiency.FLUENT],
        [arabic, LangPurpose.RECIPIENT, LangProficiency.NATIVE],
        [english, LangPurpose.RECIPIENT, LangProficiency.BEGINNER],
      ]
        .map(([language, purpose, proficiency]) => ({
          language_id: (language as Language).id,
          purpose,
          proficiency,
        }))
        .sort(
          (a, b) =>
            String(a.purpose).localeCompare(String(b.purpose)) ||
            a.language_id - b.language_id,
        ),
    );
  });

  it("gives a language new to a purpose the default proficiency", async () => {
    await setLanguages([[german, LangPurpose.GENERAL, LangProficiency.FLUENT]]);

    const res = await patch({
      languagesMain: [{ id: german.id, title: german.title }],
      languagesResidents: [
        { id: german.id, title: german.title },
        { id: arabic.id, title: arabic.title },
      ],
    });
    expect(res.statusCode, res.body).toBe(204);

    expect(await getLanguages(true)).toEqual(
      [
        [german, LangPurpose.GENERAL, LangProficiency.FLUENT],
        [german, LangPurpose.RECIPIENT, LangProficiency.ADVANCED],
        [arabic, LangPurpose.RECIPIENT, LangProficiency.ADVANCED],
      ]
        .map(([language, purpose, proficiency]) => ({
          language_id: (language as Language).id,
          purpose,
          proficiency,
        }))
        .sort(
          (a, b) =>
            String(a.purpose).localeCompare(String(b.purpose)) ||
            a.language_id - b.language_id,
        ),
    );
  });
});
