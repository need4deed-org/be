import { FastifyInstance } from "fastify";
import {
  LangPurpose,
  OpportunityStatusType,
  OpportunityType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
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
  const suffix = randomNumericSuffix();
  const email = `coordinator-patch-languages-${suffix}@test.need4deed.org`;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    german = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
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
      { language_id: german.id, purpose: LangPurpose.TRANSLATION },
    ]);
  });
});
