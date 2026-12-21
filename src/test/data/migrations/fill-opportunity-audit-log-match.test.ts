import {
  ApiOpportunityAuditLogMatch,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { QueryRunner } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataSource } from "../../../data/data-source";
import OpportunityAuditLog from "../../../data/entity/opportunity/opportunity-audit-log.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { fillOpportunityAuditLogMatch } from "../../../data/utils/fill-opportunity-audit-log-match";
import { randomNumericSuffix } from "../../random";
import { createOpportunity } from "../match-fixtures";

describe("fillOpportunityAuditLogMatch", () => {
  const suffix = randomNumericSuffix();
  let queryRunner: QueryRunner;
  let opportunity: Opportunity;
  let filled: number;
  const ids: Record<string, number> = {};

  const insertEntry = async (
    key: string,
    detail: string,
    {
      type = "match-changed",
      match = null,
    }: { type?: string; match?: ApiOpportunityAuditLogMatch | null } = {},
  ) => {
    const [{ id }] = await queryRunner.query(
      `INSERT INTO opportunity_audit_log (opportunity_id, type, detail, match, occurred_at)
       VALUES ($1, $2, $3, $4, now()) RETURNING id`,
      [opportunity.id, type, detail, match],
    );
    ids[key] = id;
  };

  const matchOf = async (key: string) =>
    (
      await queryRunner.manager.findOneByOrFail(OpportunityAuditLog, {
        id: ids[key],
      })
    ).match;

  beforeAll(async () => {
    if (!dataSource.isInitialized) {
      await dataSource.initialize();
    }
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    opportunity = await createOpportunity(
      queryRunner.manager,
      `Fill opportunity match ${suffix}`,
    );

    await insertEntry("linkedAs", "Volunteer #5 linked as opp-matched.");
    await insertEntry("linked", "Volunteer #6 linked.");
    await insertEntry("removed", "Volunteer #7 removed (was opp-past).");
    await insertEntry(
      "changedFrom",
      "Volunteer #8 match status changed from opp-pending to opp-active.",
    );
    await insertEntry(
      "changedTo",
      "Volunteer #9 match status changed to opp-active.",
    );
    await insertEntry("unparsable", "Volunteer #10 did something else.");
    await insertEntry("tooLong", "Volunteer #12345678901 linked.");
    await insertEntry("otherType", "Volunteer #11 linked.", {
      type: "details-changed",
    });
    await insertEntry("alreadyFilled", "Volunteer #12 linked.", {
      match: {
        kind: "removed",
        volunteerId: 99,
        from: OpportunityVolunteerStatusType.PAST,
      },
    });

    filled = await fillOpportunityAuditLogMatch(queryRunner, [opportunity.id]);
  });

  afterAll(async () => {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  });

  it("fills every parsable match-changed entry without a match", () => {
    expect(filled).toBe(5);
  });

  it("parses each kind with the volunteer id", async () => {
    expect(await matchOf("linkedAs")).toEqual({
      kind: "linked",
      volunteerId: 5,
      to: "opp-matched",
    });
    expect(await matchOf("linked")).toEqual({ kind: "linked", volunteerId: 6 });
    expect(await matchOf("removed")).toEqual({
      kind: "removed",
      volunteerId: 7,
      from: "opp-past",
    });
    expect(await matchOf("changedFrom")).toEqual({
      kind: "status-changed",
      volunteerId: 8,
      from: "opp-pending",
      to: "opp-active",
    });
    expect(await matchOf("changedTo")).toEqual({
      kind: "status-changed",
      volunteerId: 9,
      to: "opp-active",
    });
  });

  it("leaves unparsable, other-type and already filled entries alone", async () => {
    expect(await matchOf("unparsable")).toBeNull();
    expect(await matchOf("tooLong")).toBeNull();
    expect(await matchOf("otherType")).toBeNull();
    expect(await matchOf("alreadyFilled")).toEqual({
      kind: "removed",
      volunteerId: 99,
      from: "opp-past",
    });
  });
});
