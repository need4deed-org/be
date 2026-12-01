import type { FastifyRequest } from "fastify";
import { QueryRunner } from "typeorm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dataSource } from "../../../../data/data-source";
import Agent from "../../../../data/entity/opportunity/agent.entity";
import {
  findNeed4deedAgentId,
  getNeed4deedAgentId,
  isNeed4deedWebsite,
} from "../../../../server/utils/data/need4deed-agent";
import { ensureNeed4deedAgent } from "../../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../../random";

describe("isNeed4deedWebsite", () => {
  it.each([
    "need4deed.org",
    "https://www.need4deed.org/",
    " HTTP://NEED4DEED.ORG:443/de?x=1 ",
  ])("accepts %s", (website) => {
    expect(isNeed4deedWebsite(website)).toBe(true);
  });

  it.each([
    "https://need4deed.org.example.com/",
    "https://notneed4deed.org",
    "https://example.org/need4deed.org",
    "https://app.need4deed.org.evil/",
    null,
    "",
  ])("rejects %s", (website) => {
    expect(isNeed4deedWebsite(website)).toBe(false);
  });
});

describe("need4deed agent lookup", () => {
  let need4deedAgentId: number;

  beforeAll(async () => {
    need4deedAgentId = await ensureNeed4deedAgent();
  });

  describe("findNeed4deedAgentId", () => {
    let queryRunner: QueryRunner;

    beforeEach(async () => {
      queryRunner = dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
    });

    afterEach(async () => {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    });

    const addAgent = (website: string) =>
      queryRunner.manager.save(
        new Agent({ title: `lookalike ${randomNumericSuffix()}`, website }),
      );

    const hideCommittedNeed4deedAgents = () =>
      queryRunner.manager.query(
        "UPDATE agent SET website = NULL WHERE website ILIKE '%need4deed.org%'",
      );

    it("finds the agent whose website host is need4deed.org", async () => {
      expect(await findNeed4deedAgentId(queryRunner.manager)).toBe(
        need4deedAgentId,
      );
    });

    it.each([
      "https://need4deed.org.example.com/",
      "https://notneed4deed.org",
      "https://example.org/need4deed.org",
      "https://app.need4deed.org.evil/",
    ])("ignores look-alike website %s", async (website) => {
      await hideCommittedNeed4deedAgents();
      await addAgent(website);
      expect(await findNeed4deedAgentId(queryRunner.manager)).toBeNull();
    });

    it("treats none as need4deed's when several agents match", async () => {
      await addAgent("https://need4deed.org");
      expect(await findNeed4deedAgentId(queryRunner.manager)).toBeNull();
    });

    it.each([
      "need4deed.org",
      "HTTP://NEED4DEED.ORG",
      " https://www.need4deed.org:443/de ",
    ])("matches the need4deed host written as %s", async (website) => {
      await hideCommittedNeed4deedAgents();
      const variant = await addAgent(website);
      expect(await findNeed4deedAgentId(queryRunner.manager)).toBe(variant.id);
    });
  });

  describe("getNeed4deedAgentId", () => {
    it("resolves the committed need4deed agent and caches it", async () => {
      const request = {
        server: { db: { agentRepository: { manager: dataSource.manager } } },
      } as unknown as FastifyRequest;
      expect(await getNeed4deedAgentId(request)).toBe(need4deedAgentId);

      const cachedOnly = {
        server: { db: { agentRepository: { manager: null } } },
      } as unknown as FastifyRequest;
      expect(await getNeed4deedAgentId(cachedOnly)).toBe(need4deedAgentId);
    });
  });
});
